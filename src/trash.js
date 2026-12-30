/**
 * dsh-session-manager — recycle bin (trash), retention settings, and
 * permanent-delete cleanup.
 *
 * Soft delete moves a Session out of DSH's `sessions/` tree into a plugin-
 * owned trash entry, together with its project-cache record. DSH scans the
 * sessions tree on startup, so leaving the directory in place would resurrect
 * the Session. Permanent delete removes the trashed Session, attachment
 * objects used by no other Session, regenerable image cache, and the
 * workspace files the Session created for which the user confirmed cleanup.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { PROJCACHE_DIR, SESSIONS_DIR, findSessionDir } from './core.js'
import { encodeSegment } from './paths.js'
import {
  deriveJournalCandidates, inspectFile, isPathInside, JOURNAL_VERSION, journalRoot, readJournal, removeJournal, workspaceRelativePath,
} from './journal.js'
import {
  attachmentIdsInText, collectLogWritePaths, collectToolActivityIntervals, findSessionLogFiles, parseLogLines, readLogText, readSessionDirLogText,
} from './session-log.js'
import { scanWorkspaceProduced } from './workspace-scan.js'

export const DEFAULT_RETENTION_DAYS = 7
export const RETENTION_OPTIONS = [3, 7, 30, 0] // 0 means keep forever

export function managerDir(home) { return join(home, 'session-manager') }
export function trashRoot(home) { return join(home, 'session-manager', 'trash') }
export function trashEntryDir(home, id) { return join(trashRoot(home), encodeSegment(id)) }
export function settingsFile(home) { return join(home, 'session-manager', 'settings.json') }

function validRetention(value) {
  const n = Number(value)
  return RETENTION_OPTIONS.includes(n) ? n : null
}

/** @returns {{retentionDays: number}} */
export function readSettings(home) {
  try {
    const json = JSON.parse(readFileSync(settingsFile(home), 'utf8'))
    const days = validRetention(json?.retentionDays)
    return { retentionDays: days === null ? DEFAULT_RETENTION_DAYS : days }
  } catch {
    return { retentionDays: DEFAULT_RETENTION_DAYS }
  }
}

export function writeSettings(home, patch) {
  const next = { ...readSettings(home) }
  if (patch && typeof patch === 'object' && 'retentionDays' in patch) {
    const days = validRetention(patch.retentionDays)
    if (days === null) throw new Error('retentionDays 只能是 3、7、30 或 0（永久）')
    next.retentionDays = days
  }
  mkdirSync(managerDir(home), { recursive: true })
  const file = settingsFile(home)
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, JSON.stringify({ version: 1, ...next }, null, 2) + '\n', 'utf8')
  renameSync(tmp, file)
  return next
}

export function normalizeRetentionSelection(value) {
  return validRetention(value)
}

function normalizeRel(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/\\/g, '/').replace(/^\.\//, '')
}

function relKey(value) {
  const rel = normalizeRel(value)
  return process.platform === 'win32' ? rel.toLowerCase() : rel
}

function absKey(value) {
  const abs = resolve(value)
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

/** Byte size and file count under one file or directory (best effort). */
function measurePath(target) {
  let bytes = 0
  let files = 0
  const walk = (p) => {
    let st
    try { st = statSync(p) } catch { return }
    if (st.isFile()) { bytes += st.size; files += 1; return }
    if (!st.isDirectory()) return
    let names
    try { names = readdirSync(p) } catch { return }
    for (const name of names) walk(join(p, name))
  }
  walk(target)
  return { bytes, files }
}

function readMetaFile(dir, fallbackId) {
  try {
    const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'))
    if (!meta || typeof meta.sessionId !== 'string' || meta.sessionId === '') return null
    return { ...meta, sessionId: fallbackId ?? meta.sessionId }
  } catch {
    return null
  }
}

export function readTrashMeta(home, id) {
  if (typeof id !== 'string' || id === '') return null
  return readMetaFile(trashEntryDir(home, id), id)
}

function expiryOf(meta, retentionDays) {
  if (!retentionDays) return null
  const started = Date.parse(meta.deletedAt)
  if (!Number.isFinite(started)) return null
  return new Date(started + retentionDays * 24 * 3600 * 1000).toISOString()
}

function publicTrashItem(home, meta, retentionDays) {
  const dir = trashEntryDir(home, meta.sessionId)
  return {
    id: meta.sessionId,
    sessionId: meta.sessionId,
    title: meta.title || meta.sessionId,
    workspaceTitle: meta.workspaceTitle || null,
    workspacePath: meta.workspacePath || meta.cwd || null,
    cwd: meta.cwd || null,
    deletedAt: meta.deletedAt || null,
    expiresAt: expiryOf(meta, retentionDays),
    archived: meta.archived === true,
    pinned: meta.pinned === true,
    sizeBytes: Number.isFinite(meta.sizeBytes) ? meta.sizeBytes : 0,
    hasSession: existsSync(join(dir, 'session')),
  }
}

/** All trash entries, newest deletion first. */
export function listTrashMetas(home) {
  const root = trashRoot(home)
  if (!existsSync(root)) return []
  let names
  try { names = readdirSync(root, { withFileTypes: true }) } catch { return [] }
  const metas = []
  for (const entry of names) {
    if (!entry.isDirectory()) continue
    const dir = join(root, entry.name)
    const meta = readMetaFile(dir)
    if (meta) metas.push(meta)
  }
  metas.sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)))
  return metas
}

export function listTrash(home) {
  const settings = readSettings(home)
  const items = listTrashMetas(home).map((meta) => publicTrashItem(home, meta, settings.retentionDays))
  return { items, retentionDays: settings.retentionDays }
}

/**
 * Move one Session's content directory and project-cache record into the
 * plugin trash. Registry/domain accounting is the caller's responsibility.
 * @param {object} input - {sessionId,title,cwd,archived,pinned,workspaceId,workspaceTitle,workspacePath}
 * @returns {object} meta
 */
export function moveSessionToTrash(home, input) {
  const sessionId = input?.sessionId
  if (typeof sessionId !== 'string' || sessionId === '') throw new Error('sessionId required')
  const dest = trashEntryDir(home, sessionId)
  if (existsSync(dest)) throw new Error('该会话已在回收站中')
  const sessionDir = findSessionDir(home, input.cwd, sessionId)
  const cacheFile = join(home, PROJCACHE_DIR, `${sessionId}.json`)
  const hasCache = existsSync(cacheFile)
  if (!sessionDir && !hasCache) throw new Error('未找到该会话的本地文件')

  mkdirSync(trashRoot(home), { recursive: true })
  const staging = join(trashRoot(home), `.staging-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(staging)
  let movedSession = false
  let movedCache = false
  let projectDir = null
  try {
    if (sessionDir) {
      projectDir = relative(join(home, SESSIONS_DIR), dirname(sessionDir))
      renameSync(sessionDir, join(staging, 'session'))
      movedSession = true
    }
    if (hasCache) {
      renameSync(cacheFile, join(staging, 'projcache.json'))
      movedCache = true
    }
    const meta = {
      version: 1,
      sessionId,
      title: input.title || null,
      cwd: input.cwd || null,
      workspaceId: input.workspaceId || null,
      workspaceTitle: input.workspaceTitle || null,
      workspacePath: input.workspacePath || null,
      archived: input.archived === true,
      pinned: input.pinned === true,
      deletedAt: new Date().toISOString(),
      projectDir,
      hasSessionDir: movedSession,
      sizeBytes: measurePath(join(staging, 'session')).bytes + (movedCache ? measurePath(join(staging, 'projcache.json')).bytes : 0),
    }
    writeFileSync(join(staging, 'meta.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8')
    renameSync(staging, dest)
    return meta
  } catch (error) {
    // Roll the file moves back so a failed soft delete never loses the Session.
    if (movedSession) {
      try {
        mkdirSync(dirname(sessionDir), { recursive: true })
        renameSync(join(staging, 'session'), sessionDir)
      } catch { /* reported through the original failure */ }
    }
    if (movedCache) {
      try {
        mkdirSync(dirname(cacheFile), { recursive: true })
        renameSync(join(staging, 'projcache.json'), cacheFile)
      } catch { /* reported through the original failure */ }
    }
    try { rmSync(staging, { recursive: true, force: true }) } catch { /* best effort */ }
    throw new Error(`移入回收站失败：${error && error.message ? error.message : String(error)}`)
  }
}

/**
 * Move a trashed Session's files back to their original DSH locations. The
 * trash entry (meta.json) stays until the caller has re-attached accounting and
 * calls finishRestore(). On error, already-moved files are moved back.
 */
export function restoreSessionFiles(home, id) {
  const meta = readTrashMeta(home, id)
  if (!meta) throw new Error('回收站中不存在该会话')
  const trashDir = trashEntryDir(home, id)
  const targetProject = join(home, SESSIONS_DIR, ...(meta.projectDir ? String(meta.projectDir).split(/[\\/]+/) : []))
  const targetDir = join(targetProject, encodeSegment(meta.sessionId))
  const cacheFile = join(home, PROJCACHE_DIR, `${meta.sessionId}.json`)
  const trashSession = join(trashDir, 'session')
  const trashCache = join(trashDir, 'projcache.json')
  if (existsSync(trashSession) && existsSync(targetDir)) throw new Error('原会话目录已存在，无法还原')
  if (existsSync(trashCache) && existsSync(cacheFile)) throw new Error('原会话缓存记录已存在，无法还原')
  let movedSession = false
  let movedCache = false
  try {
    if (existsSync(trashSession)) {
      mkdirSync(targetProject, { recursive: true })
      renameSync(trashSession, targetDir)
      movedSession = true
    }
    if (existsSync(trashCache)) {
      mkdirSync(dirname(cacheFile), { recursive: true })
      renameSync(trashCache, cacheFile)
      movedCache = true
    }
    return meta
  } catch (error) {
    if (movedSession) {
      try { renameSync(targetDir, trashSession) } catch { /* best effort */ }
    }
    if (movedCache) {
      try { renameSync(cacheFile, trashCache) } catch { /* best effort */ }
    }
    throw new Error(`还原会话文件失败：${error && error.message ? error.message : String(error)}`)
  }
}

/** Move restored files back into the trash entry when re-attachment fails. */
export function rollbackRestoredFiles(home, id) {
  const meta = readTrashMeta(home, id)
  if (!meta) return false
  const trashDir = trashEntryDir(home, id)
  const targetProject = join(home, SESSIONS_DIR, ...(meta.projectDir ? String(meta.projectDir).split(/[\\/]+/) : []))
  const targetDir = join(targetProject, encodeSegment(meta.sessionId))
  const cacheFile = join(home, PROJCACHE_DIR, `${meta.sessionId}.json`)
  try {
    if (existsSync(targetDir) && !existsSync(join(trashDir, 'session'))) {
      renameSync(targetDir, join(trashDir, 'session'))
    }
    if (existsSync(cacheFile) && !existsSync(join(trashDir, 'projcache.json'))) {
      renameSync(cacheFile, join(trashDir, 'projcache.json'))
    }
    return true
  } catch {
    return false
  }
}

/** Remove the remaining trash entry (meta.json) after a successful restore. */
export function finishRestore(home, id) {
  rmSync(trashEntryDir(home, id), { recursive: true, force: true })
}

/**
 * Compute the workspace files that a trash entry can offer for cleanup.
 * Journal-backed rows (new Sessions) are pre-selected only while unchanged;
 * log-inferred rows (legacy Sessions or missing journal rows) are never
 * pre-selected.
 */
export function computeWorkspaceCandidates(home, meta) {
  const root = meta.workspacePath || meta.cwd || null
  if (!root) return []
  const candidates = []
  const seen = new Set()
  const journal = readJournal(home, meta.sessionId)
  for (const c of deriveJournalCandidates(journal, root)) {
    const key = absKey(c.absPath)
    if (seen.has(key)) continue
    seen.add(key)
    candidates.push(c)
  }
  const trashDir = trashEntryDir(home, meta.sessionId)
  const text = readSessionDirLogText(join(trashDir, 'session'))
  if (text !== null) {
    const events = parseLogLines(text)
    const cwd = meta.cwd || root
    for (const item of collectLogWritePaths(events)) {
      let abs
      try { abs = isAbsolute(item.path) ? resolve(item.path) : resolve(cwd, item.path) } catch { continue }
      if (!isPathInside(root, abs)) continue
      const key = absKey(abs)
      if (seen.has(key)) continue
      let st
      try { st = lstatSync(abs) } catch { continue }
      if (!st.isFile()) continue
      const rel = workspaceRelativePath(root, abs)
      if (rel === null || rel === '') continue
      seen.add(key)
      candidates.push({
        path: rel, absPath: abs, size: st.size, source: 'log', selected: false, locked: false,
        note: '由会话日志推断，请勾选确认', tool: item.tool,
      })
    }
    // Files created by shell commands, scripts, or browser automation never
    // show up as file-tool targets. Attribute them by the Session's own tool
    // timeline instead; these rows always stay unchecked for the user to
    // review. Files another Session's journal recorded as created are left
    // out, so concurrent Sessions do not claim each other's tracked outputs.
    const intervals = collectToolActivityIntervals(events)
    if (intervals.length > 0) {
      const skip = new Set([...seen, ...otherSessionCreatedKeys(home, meta.sessionId)])
      const eventTimes = events.map((event) => event && typeof event.time === 'number' ? event.time : null).filter((time) => time !== null)
      const lastEvent = Math.max(...intervals.map((interval) => interval.end), ...eventTimes)
      const lastActivity = lastEvent + 2000
      for (const found of scanWorkspaceProduced(root, intervals, { skip, activityEnd: lastEvent }).files) {
        const key = absKey(found.absPath)
        if (seen.has(key)) continue
        const rel = workspaceRelativePath(root, found.absPath)
        if (rel === null || rel === '') continue
        seen.add(key)
        // A later writer may have reused or changed the file after this
        // Session stopped. Such a file is shown for reference but locked, just
        // like a journal file whose bytes changed after the recorded turn.
        const changedLater = found.via !== 'mtime' && found.mtimeMs > lastActivity
        candidates.push({
          path: rel, absPath: found.absPath, size: found.size, source: 'scan', selected: false, locked: changedLater,
          note: changedLater
            ? '会话结束后被修改，已保留'
            : found.via === 'directory'
              ? '位于会话新建目录内（按会话时间窗推断），请核对后勾选'
              : found.via === 'birth'
                ? '会话执行工具期间新建（按时间窗推断），请核对后勾选'
                : '会话执行工具期间出现（无法读取创建时间，按修改时间推断），请核对后勾选',
        })
      }
    }
  }
  candidates.sort((a, b) => a.path.localeCompare(b.path))
  return candidates
}

/** Absolute paths other Sessions' journals recorded as files they created. */
function otherSessionCreatedKeys(home, exceptSessionId) {
  const keys = new Set()
  let names
  try { names = readdirSync(journalRoot(home)) } catch { return keys }
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    let journal
    try { journal = JSON.parse(readFileSync(join(journalRoot(home), name), 'utf8')) } catch { continue }
    if (!journal || journal.version !== JOURNAL_VERSION || typeof journal.turns !== 'object' || journal.turns === null) continue
    if (journal.sessionId === exceptSessionId) continue
    for (const turn of Object.values(journal.turns)) {
      for (const entry of turn?.files ?? []) {
        if (entry?.action === 'created' && typeof entry.absPath === 'string') keys.add(absKey(entry.absPath))
      }
    }
  }
  return keys
}

function publicMeta(meta, retentionDays, home) {
  const dir = trashEntryDir(home, meta.sessionId)
  return {
    id: meta.sessionId,
    sessionId: meta.sessionId,
    title: meta.title || meta.sessionId,
    workspaceTitle: meta.workspaceTitle || null,
    workspacePath: meta.workspacePath || meta.cwd || null,
    cwd: meta.cwd || null,
    deletedAt: meta.deletedAt || null,
    expiresAt: expiryOf(meta, retentionDays),
    archived: meta.archived === true,
    pinned: meta.pinned === true,
    sizeBytes: Number.isFinite(meta.sizeBytes) ? meta.sizeBytes : 0,
    hasSessionDir: existsSync(join(dir, 'session')),
  }
}

/** Preview what permanent deletion would clean for the given trash ids. */
export function previewTrash(home, ids) {
  const settings = readSettings(home)
  const entries = []
  for (const id of ids) {
    const meta = readTrashMeta(home, id)
    if (!meta) continue
    const candidates = computeWorkspaceCandidates(home, meta).map(({ absPath, expectedHash, ...rest }) => rest)
    entries.push({ ...publicMeta(meta, settings.retentionDays, home), workspaceFiles: candidates })
  }
  return entries
}

/** All Session log files that could reference a shared attachment. */
function otherLogFiles(home, skipTrashDir) {
  const files = []
  for (const file of findSessionLogFiles(join(home, SESSIONS_DIR), 5)) files.push(file)
  for (const file of findSessionLogFiles(trashRoot(home), 5)) {
    if (isPathInside(skipTrashDir, file)) continue
    files.push(file)
  }
  return files
}

function attachmentPaths(home, id) {
  const hex = id.startsWith('sha256:') ? id.slice(7) : id
  const prefix = hex.slice(0, 2)
  return [
    join(home, 'attachments', 'v1', 'objects', prefix, hex),
    join(home, 'attachments', 'v1', 'file-objects', prefix, hex),
    join(home, 'attachments', 'v1', 'files', prefix, hex),
  ]
}

/**
 * Delete attachment objects referenced by this Session and by no other
 * remaining Session. Any unreadable other log makes the scan incomplete and
 * turns attachment cleanup into a no-op (best-effort, never guesses).
 */
export function cleanupAttachmentsForTrashed(home, trashedSessionId) {
  const trashDir = trashEntryDir(home, trashedSessionId)
  const ownText = readSessionDirLogText(join(trashDir, 'session'))
  if (ownText === null) return { deleted: [], keptShared: 0, skipped: false, warnings: [] }
  const own = attachmentIdsInText(ownText)
  if (own.size === 0) return { deleted: [], keptShared: 0, skipped: false, warnings: [] }
  const warnings = []
  const others = new Set()
  for (const file of otherLogFiles(home, trashDir)) {
    try {
      const text = readLogText(file)
      for (const id of attachmentIdsInText(text)) others.add(id)
    } catch (error) {
      warnings.push(`无法读取其他会话日志 ${file}，已跳过附件清理`)
      return { deleted: [], keptShared: 0, skipped: true, warnings }
    }
  }
  const deleted = []
  let keptShared = 0
  let bytes = 0
  for (const id of own) {
    if (others.has(id)) { keptShared += 1; continue }
    for (const p of attachmentPaths(home, id)) {
      if (!existsSync(p)) continue
      try {
        bytes += measurePath(p).bytes
        rmSync(p, { recursive: true, force: true })
        if (!deleted.includes(id)) deleted.push(id)
      } catch (error) {
        warnings.push(`无法删除附件 ${id}：${error && error.message ? error.message : String(error)}`)
      }
    }
  }
  return { deleted, keptShared, skipped: false, warnings, bytes }
}

/** Clear the regenerable request-image cache (attachments themselves stay). */
export function clearRequestImageCache(home) {
  const dir = join(home, 'cache', 'attachments', 'request-images')
  if (!existsSync(dir)) return { cleared: true, warnings: [] }
  try {
    rmSync(dir, { recursive: true, force: true })
    return { cleared: true, warnings: [] }
  } catch (error) {
    return { cleared: false, warnings: [`无法清空图片请求缓存：${error && error.message ? error.message : String(error)}`] }
  }
}

function pruneEmptyParents(absPath, root, stopAt) {
  let dir = dirname(absPath)
  const stop = resolve(stopAt)
  let guard = 0
  while (guard++ < 64) {
    const resolved = resolve(dir)
    if (resolved === stop) break
    if (!isPathInside(root, resolved)) break
    let names
    try { names = readdirSync(resolved) } catch { break }
    if (names.length > 0) break
    try { rmdirSync(resolved) } catch { break }
    dir = dirname(resolved)
  }
}

/**
 * Permanently delete one trash entry. `requestedFiles` must be workspace
 * file paths chosen by the user (relative to the workspace root). Only
 * candidates the host itself can verify are deleted; everything else is
 * reported as skipped.
 */
export function purgeTrashEntry(home, id, requestedFiles) {
  const meta = readTrashMeta(home, id)
  if (!meta) throw new Error('回收站中不存在该会话')
  const dir = trashEntryDir(home, id)
  const root = meta.workspacePath || meta.cwd || null
  const warnings = []
  const skippedFiles = []
  const deletedFiles = []
  let deletedBytes = 0

  if (Array.isArray(requestedFiles) && requestedFiles.length > 0 && root) {
    const candidates = computeWorkspaceCandidates(home, meta)
    const byRel = new Map(candidates.map((c) => [relKey(c.path), c]))
    const requested = [...new Set(requestedFiles.map(relKey).filter((x) => x !== ''))]
    for (const key of requested) {
      const c = byRel.get(key)
      if (!c) { skippedFiles.push({ path: normalizeRel(key), reason: '不在可清理清单中' }); continue }
      if (c.locked) { skippedFiles.push({ path: c.path, reason: c.note || '已保留' }); continue }
      if (!isPathInside(root, c.absPath)) { skippedFiles.push({ path: c.path, reason: '路径不在工作区内' }); continue }
      let st
      try { st = lstatSync(c.absPath) } catch { skippedFiles.push({ path: c.path, reason: '文件已不存在' }); continue }
      if (!st.isFile()) { skippedFiles.push({ path: c.path, reason: '不是普通文件' }); continue }
      if (c.source === 'journal') {
        if (!c.expectedHash) { skippedFiles.push({ path: c.path, reason: '无法校验内容，已保留' }); continue }
        const now = inspectFile(c.absPath)
        if (!now || now.hash !== c.expectedHash) {
          skippedFiles.push({ path: c.path, reason: '内容已变化，已保留' })
          continue
        }
      }
      try {
        unlinkSync(c.absPath)
        deletedFiles.push(c.path)
        deletedBytes += st.size
        pruneEmptyParents(c.absPath, root, root)
      } catch (error) {
        skippedFiles.push({ path: c.path, reason: `删除失败：${error && error.message ? error.message : String(error)}` })
      }
    }
  }

  const attachments = cleanupAttachmentsForTrashed(home, id)
  warnings.push(...attachments.warnings)
  const cache = clearRequestImageCache(home)
  warnings.push(...cache.warnings)

  let removed = false
  try {
    rmSync(dir, { recursive: true, force: true })
    removed = true
  } catch (error) {
    warnings.push(`无法删除回收站目录：${error && error.message ? error.message : String(error)}`)
  }
  if (removed) removeJournal(home, meta.sessionId)
  return {
    id,
    ok: removed,
    ...(removed ? {} : { error: '回收站目录删除失败，请重试' }),
    deletedFiles,
    deletedBytes,
    skippedFiles,
    deletedAttachments: attachments.deleted.length,
    keptSharedAttachments: attachments.keptShared,
    attachmentsSkipped: attachments.skipped === true,
    cacheCleared: cache.cleared,
    warnings,
  }
}

/** Purge every selection in one request; one failure does not stop others. */
export function purgeTrashSelections(home, selections) {
  const results = []
  for (const selection of Array.isArray(selections) ? selections : []) {
    const id = selection && selection.id
    try {
      results.push(purgeTrashEntry(home, id, selection && selection.files))
    } catch (error) {
      results.push({ id, ok: false, error: error && error.message ? error.message : String(error) })
    }
  }
  return results
}

/**
 * Auto-purge entries older than the retention window. Never selects legacy
 * log-inferred files: only journal-verified, unchanged created files are
 * removed automatically.
 */
export function autoPurgeExpired(home, now = Date.now()) {
  const settings = readSettings(home)
  if (!settings.retentionDays) return []
  const results = []
  for (const meta of listTrashMetas(home)) {
    const started = Date.parse(meta.deletedAt)
    if (!Number.isFinite(started)) continue
    if (now - started < settings.retentionDays * 24 * 3600 * 1000) continue
    const candidates = computeWorkspaceCandidates(home, meta)
    const files = candidates.filter((c) => c.source === 'journal' && c.selected && !c.locked).map((c) => c.path)
    try {
      results.push({ ...purgeTrashEntry(home, meta.sessionId, files), auto: true })
    } catch (error) {
      results.push({ id: meta.sessionId, ok: false, auto: true, error: error && error.message ? error.message : String(error) })
    }
  }
  return results
}
