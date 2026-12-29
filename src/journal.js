/**
 * dsh-session-manager — per-session output journal.
 *
 * The journal is the plugin's durable answer to "which workspace files did
 * this Session create?". DSH's own per-turn changed-file summaries live only
 * in Host memory, so the Host listener records each turn's summary into
 * `~/.dsh/session-manager/journal/<sessionId>.json` as soon as it appears.
 *
 * A turn record keeps every listed file with its classification:
 *   created  — file did not exist at turn start and exists at turn end
 *   modified — file existed before the turn and still exists
 *   deleted  — file existed before the turn and is gone at turn end
 *   touched  — listed but its before/after existence could not be verified
 * A file is eligible for cleanup only when some recorded turn created it, the
 * latest turn still leaves it present, and its current content hash matches the
 * hash recorded at that latest turn. Anything uncertain stays.
 */
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { encodeSegment } from './paths.js'

export const JOURNAL_VERSION = 1
/** Files larger than this are never hashed or treated as eligible. */
export const MAX_HASH_BYTES = 64 * 1024 * 1024

export function journalRoot(home) {
  return join(home, 'session-manager', 'journal')
}

export function journalFileFor(home, sessionId) {
  return join(journalRoot(home), `${encodeSegment(sessionId)}.json`)
}

/** Read one session journal, or null when missing/unreadable. */
export function readJournal(home, sessionId) {
  const file = journalFileFor(home, sessionId)
  if (!existsSync(file)) return null
  try {
    const json = JSON.parse(readFileSync(file, 'utf8'))
    if (!json || json.version !== JOURNAL_VERSION || typeof json.turns !== 'object' || json.turns === null) return null
    return json
  } catch {
    return null
  }
}

/** Atomically persist one journal. */
export function writeJournal(home, journal) {
  const file = journalFileFor(home, journal.sessionId)
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, JSON.stringify(journal, null, 2) + '\n', 'utf8')
  renameSync(tmp, file)
}

export function removeJournal(home, sessionId) {
  try { rmSync(journalFileFor(home, sessionId), { force: true }) } catch { /* best effort */ }
}

/**
 * Replace the recorded contribution of one turn (the latest summary for a turn
 * supersedes earlier summaries of that turn).
 * @returns {object} the next journal object.
 */
export function mergeJournalTurn(journal, { sessionId, turn, cwd, files, recordedAt = new Date().toISOString() }) {
  const base = journal && journal.version === JOURNAL_VERSION && journal.turns ? journal : {
    version: JOURNAL_VERSION, sessionId, workspaceRoot: null, turns: {},
  }
  return {
    ...base,
    sessionId,
    workspaceRoot: base.workspaceRoot || cwd || null,
    turns: {
      ...base.turns,
      [String(turn)]: { turn, cwd, recordedAt, files: Array.isArray(files) ? files : [] },
    },
  }
}

/** Whether resolved `target` is the same as or inside resolved `root`. */
export function isPathInside(root, target) {
  if (typeof root !== 'string' || typeof target !== 'string') return false
  if (!isAbsolute(root) || !isAbsolute(target)) return false
  let r = resolve(root)
  let t = resolve(target)
  if (process.platform === 'win32') { r = r.toLowerCase(); t = t.toLowerCase() }
  if (t === r) return true
  return t.startsWith(r.endsWith(sep) ? r : r + sep)
}

/** Relative slash path used as the public workspace-file key. */
export function workspaceRelativePath(root, absPath) {
  if (!isPathInside(root, absPath)) return null
  return relative(resolve(root), resolve(absPath)).split(sep).join('/')
}

/** Stat + SHA-256 one existing regular file; null when missing or too large. */
export function inspectFile(absPath, { maxBytes = MAX_HASH_BYTES } = {}) {
  try {
    const st = lstatSync(absPath)
    if (!st.isFile()) return null
    if (st.size > maxBytes) return { size: st.size, mtimeMs: st.mtimeMs, hash: null, tooLarge: true }
    const hash = createHash('sha256').update(readFileSync(absPath)).digest('hex')
    return { size: st.size, mtimeMs: st.mtimeMs, hash }
  } catch {
    return null
  }
}

/**
 * Derive the cleanup candidates for one journaled Session.
 * Only files the Session created, that still exist, and whose bytes have not
 * changed since the Session last wrote them are selected. Journal paths are
 * restricted to the Session's recorded workspace root.
 * @returns {Array<{path: string, absPath: string, size: number, source: 'journal', selected: boolean, locked: boolean, note: string}>}
 */
export function deriveJournalCandidates(journal, fallbackRoot) {
  if (!journal || typeof journal.turns !== 'object' || journal.turns === null) return []
  const root = journal.workspaceRoot || fallbackRoot
  if (typeof root !== 'string' || root === '') return []
  const byKey = new Map()
  const turns = Object.values(journal.turns).sort((a, b) => Number(a.turn) - Number(b.turn))
  for (const turn of turns) {
    for (const entry of turn.files ?? []) {
      if (!entry || typeof entry.absPath !== 'string') continue
      const key = process.platform === 'win32' ? entry.absPath.toLowerCase() : entry.absPath
      let rec = byKey.get(key)
      if (!rec) { rec = { absPath: entry.absPath, created: false, latest: null }; byKey.set(key, rec) }
      if (entry.action === 'created') rec.created = true
      rec.latest = entry
    }
  }
  const out = []
  for (const rec of byKey.values()) {
    if (!rec.created || !rec.latest) continue
    if (rec.latest.action === 'deleted') continue
    if (!isPathInside(root, rec.absPath)) continue
    const rel = workspaceRelativePath(root, rec.absPath)
    if (rel === null || rel === '') continue
    const current = inspectFile(rec.absPath)
    if (current === null) continue
    let selected = false
    let locked = true
    let note
    if (rec.latest.hash && current.hash && current.hash === rec.latest.hash) {
      selected = true
      locked = false
      note = '本会话新建，之后未被修改'
    } else if (!rec.latest.hash || current.hash === null) {
      note = '无法校验内容，已保留'
    } else {
      note = '之后被修改，已保留'
    }
    out.push({
      path: rel, absPath: rec.absPath, size: current.size, source: 'journal', selected, locked, note,
      expectedHash: rec.latest.hash || null,
    })
  }
  out.sort((a, b) => a.path.localeCompare(b.path))
  return out
}
