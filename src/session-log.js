/**
 * dsh-session-manager — read-only helpers for DSH session log artifacts.
 *
 * A current session log is a concatenation of independent Zstandard frames
 * (one per durable append batch). Node's one-shot zstd helper only decodes one
 * frame, so the structural frame scanner below locates every complete frame
 * first. The scan is deliberately tolerant of a torn final frame: everything
 * before it is still readable.
 *
 * Also extracts the two things permanent deletion needs from a transcript:
 * content-addressed attachment ids and file paths a file tool wrote.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const ZSTD_MAGIC = 0xFD2FB528

/** File names a session content directory may hold across format generations. */
export const SESSION_LOG_FILE = /^session(\.v\d+)?\.jsonl(\.zstd)?$/

/** Whether a path has zstd frame magic. */
function isZstd(buffer) {
  return buffer.length >= 4 && buffer.readUInt32LE(0) === ZSTD_MAGIC
}

/**
 * Locate structurally complete Zstandard frames in a concatenated stream.
 * @param {Buffer} buffer
 * @returns {{ frames: Array<{start: number, end: number}>, tornStart?: number }}
 */
export function scanZstdFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4) return { frames, tornStart: start }
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) {
      throw new Error(`corrupt Zstandard session log: invalid frame magic at byte ${offset}`)
    }
    offset += 4
    if (offset === buffer.length) return { frames, tornStart: start }
    const descriptor = buffer.readUInt8(offset)
    offset += 1
    if ((descriptor & 0x18) !== 0) throw new Error('corrupt Zstandard session log: reserved frame-header bit')
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 0x20) !== 0
    const checksum = (descriptor & 0x04) !== 0
    const dictionaryFlag = descriptor & 0x03
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0
      ? (singleSegment ? 1 : 0)
      : 1 << contentSizeFlag
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buffer.length - offset < remainingHeaderBytes) return { frames, tornStart: start }
    offset += remainingHeaderBytes
    for (;;) {
      if (buffer.length - offset < 3) return { frames, tornStart: start }
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 0x03
      const blockSize = blockHeader >>> 3
      if (blockType === 0x03) throw new Error('corrupt Zstandard session log: reserved block type')
      const payloadBytes = blockType === 0x01 ? 1 : blockSize
      if (buffer.length - offset < payloadBytes) return { frames, tornStart: start }
      offset += payloadBytes
      if (lastBlock) break
    }
    if (checksum) {
      if (buffer.length - offset < 4) return { frames, tornStart: start }
      offset += 4
    }
    frames.push({ start, end: offset })
  }
  return { frames }
}

/**
 * Decode complete frames, or return the bytes of a plaintext JSONL log.
 * @param {string} file
 * @returns {string}
 */
export function readLogText(file) {
  const buffer = readFileSync(file)
  if (!isZstd(buffer)) {
    // A .zstd artifact without frame magic is corrupt, not plaintext. Refuse it
    // so a shared-attachment scan that cannot read one Session fails safe.
    if (file.toLowerCase().endsWith('.zstd') && buffer.length > 0) throw new Error('corrupt Zstandard session log: missing frame magic')
    return buffer.toString('utf8')
  }
  const { frames } = scanZstdFrames(buffer)
  let text = ''
  for (const frame of frames) {
    text += zstdDecompressSync(buffer.subarray(frame.start, frame.end)).toString('utf8')
  }
  return text
}

/** Parse newline-delimited JSON, dropping unparseable lines. */
export function parseLogLines(text) {
  const events = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    try { events.push(JSON.parse(line)) } catch { /* torn or unknown line */ }
  }
  return events
}

/**
 * Read and concatenate every generation log inside one session directory.
 * @param {string} dir - session content directory.
 * @returns {string | null} null when the directory holds no readable log.
 */
export function readSessionDirLogText(dir) {
  if (typeof dir !== 'string' || !existsSync(dir)) return null
  let names
  try { names = readdirSync(dir) } catch { return null }
  const logs = names.filter((name) => SESSION_LOG_FILE.test(name)).sort()
  let text = ''
  for (const name of logs) {
    try { text += readLogText(join(dir, name)) + '\n' } catch { /* skip unreadable generation */ }
  }
  return text === '' ? null : text
}

/** Every content-addressed attachment referenced by the text. */
export function attachmentIdsInText(text) {
  const set = new Set()
  const re = /sha256:[0-9a-f]{64}/g
  let match
  while ((match = re.exec(text)) !== null) set.add(match[0])
  return set
}

/**
 * Paths a patch adds or moves to. Update/Delete targets are excluded: a
 * modified file existed before, and a patch-created file is named by Add File.
 * @param {string} patch
 * @returns {Array<{ path: string, action: 'add' | 'move' }>}
 */
export function collectPatchCreatedPaths(patch) {
  const out = []
  if (typeof patch !== 'string') return out
  const re = /^\*\*\* (Add File|Move to): (.+)$/gm
  let match
  while ((match = re.exec(patch)) !== null) {
    const path = match[2].trim()
    if (path !== '') out.push({ path, action: match[1] === 'Add File' ? 'add' : 'move' })
  }
  return out
}

/** Tool names that write or edit files supplied by the agent. */
const FILE_EDIT_TOOLS = new Set([
  'write', 'edit', 'multi_edit', 'apply_patch', 'create_file', 'write_file', 'edit_file',
  'str_replace_editor', 'fs_write', 'fs_edit', 'fs_patch', 'replace_file_content',
])

const PATH_KEYS = /^(file_?path|path|target_?file|filename|absolute_?path)$/i

/** Collect path-looking values under known path keys from edit-tool arguments. */
function collectPathsFromArguments(value, out, depth = 0) {
  if (depth > 6 || value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) collectPathsFromArguments(item, out, depth + 1)
    return
  }
  for (const key of Object.keys(value)) {
    const child = value[key]
    if (typeof child === 'string' && PATH_KEYS.test(key)) {
      const trimmed = child.trim()
      if (trimmed !== '' && !/^https?:\/\//i.test(trimmed)) out.push(trimmed)
    } else if (typeof child === 'object') {
      collectPathsFromArguments(child, out, depth + 1)
    }
  }
}

/**
 * Infer files a legacy session created from its recorded tool calls. This is
 * intentionally conservative: only file-tool targets and patch Add/Move
 * targets are returned, never paths mentioned by shell commands or reads.
 * @param {object[]} events - parsed session log events.
 * @returns {Array<{ path: string, tool: string }>} unique raw paths in call order.
 */
export function collectLogWritePaths(events) {
  const seen = new Set()
  const out = []
  for (const event of events) {
    if (!event || event.type !== 'tool/call') continue
    const data = event.data ?? {}
    const name = String(data.name ?? '')
    let args = data.arguments
    if (typeof args === 'string') {
      try { args = JSON.parse(args) } catch { args = null }
    }
    if (!FILE_EDIT_TOOLS.has(name) || args === null || typeof args !== 'object') continue
    const raw = []
    if (typeof args.input === 'string') {
      for (const entry of collectPatchCreatedPaths(args.input)) raw.push(entry.path)
    }
    if (typeof args.patch === 'string') {
      for (const entry of collectPatchCreatedPaths(args.patch)) raw.push(entry.path)
    }
    if (name !== 'apply_patch') collectPathsFromArguments(args, raw)
    for (const item of raw) {
      const path = String(item).trim()
      if (path === '' || seen.has(path)) continue
      seen.add(path)
      out.push({ path, tool: name })
    }
  }
  return out
}

/** Recursively list log files beneath a directory, stopping at a depth bound. */
export function findSessionLogFiles(root, maxDepth = 5) {
  const out = []
  const walk = (dir, depth) => {
    if (depth > maxDepth) return
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full, depth + 1)
      else if (entry.isFile() && SESSION_LOG_FILE.test(entry.name)) {
        try { if (statSync(full).isFile()) out.push(full) } catch { /* vanished */ }
      }
    }
  }
  if (existsSync(root)) walk(root, 0)
  return out
}

/**
 * Time windows during which the Session had a tool call in flight. A file
 * created inside the workspace within one of these windows was most likely
 * produced by the Session, including files written by shell commands or
 * scripts that DSH's per-turn file-change summary never lists.
 * @param {object[]} events - parsed session log events.
 * @returns {Array<{ tool: string, start: number, end: number }>}
 */
export function collectToolActivityIntervals(events) {
  if (!Array.isArray(events)) return []
  const calls = new Map()
  const intervals = []
  let lastTime = null
  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    const time = typeof event.time === 'number' && Number.isFinite(event.time) ? event.time : null
    if (time !== null && (lastTime === null || time > lastTime)) lastTime = time
    if (event.type === 'tool/call') {
      const callId = event.data?.callId
      if (typeof callId === 'string' && callId !== '' && time !== null) {
        calls.set(callId, { tool: String(event.data?.name ?? ''), start: time })
      }
      continue
    }
    if (event.type !== 'tool/result') continue
    const data = event.data ?? {}
    const callId = data.message?.toolCallId ?? data.toolCallId ?? data.message?.source?.callId
    if (typeof callId !== 'string') continue
    const call = calls.get(callId)
    if (!call) continue
    calls.delete(callId)
    // A user answering a question is not a tool producing files; its window
    // usually only contains edits the user made themselves.
    if (call.tool === 'ask_user_question') continue
    const end = time !== null && time >= call.start ? time : call.start
    intervals.push({ tool: call.tool, start: call.start, end })
  }
  // An interrupted or still-running call kept the tool active until the last
  // event the log recorded; keep that tail so its side effects still count.
  if (lastTime !== null) {
    for (const call of calls.values()) {
      if (call.tool === 'ask_user_question') continue
      if (lastTime >= call.start) intervals.push({ tool: call.tool, start: call.start, end: lastTime })
    }
  }
  intervals.sort((a, b) => a.start - b.start)
  return intervals
}
