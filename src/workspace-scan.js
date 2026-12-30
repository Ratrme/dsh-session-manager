/**
 * dsh-session-manager — filesystem attribution for Session outputs.
 *
 * A Session produces files in more ways than through the file-edit tools:
 * shell commands redirect output, scripts write reports and screenshots, and
 * browser automation leaves profile directories behind. Those files never
 * appear in DSH's per-turn `workspace/changes` summary. What they do share is
 * timing: they are born inside the workspace while one of the Session's tool
 * calls is in flight. This module turns the Session log's tool-call timeline
 * into merged time windows and reports regular files created inside them.
 *
 * Results are inference only: callers must keep them opt-in for the user.
 */
import { lstatSync, readdirSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

/** Directories never worth descending into for per-session outputs. */
const SKIP_DIRECTORIES = new Set(['.git'])

/** Filesystem timestamps are coarse; allow a little clock skew around calls. */
const DEFAULT_TOLERANCE_MS = 2000

function pathKey(value) {
  const abs = resolve(value)
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

function mergeIntervals(intervals, toleranceMs) {
  const windows = []
  for (const interval of Array.isArray(intervals) ? intervals : []) {
    const start = Number(interval?.start)
    const end = Number(interval?.end)
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue
    windows.push({ start: Math.min(start, end) - toleranceMs, end: Math.max(start, end) + toleranceMs })
  }
  windows.sort((a, b) => a.start - b.start)
  const merged = []
  for (const window of windows) {
    const last = merged[merged.length - 1]
    if (last && window.start <= last.end) {
      if (window.end > last.end) last.end = window.end
      continue
    }
    merged.push({ ...window })
  }
  return merged
}

function timeInMerged(merged, time) {
  let low = 0
  let high = merged.length - 1
  let found = -1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (merged[mid].start <= time) { found = mid; low = mid + 1 } else high = mid - 1
  }
  return found >= 0 && time <= merged[found].end
}

/**
 * Walk `root` and report regular files that belong to the Session. Two rules
 * are used:
 *   - the file itself was created inside one of the tool-activity windows;
 *   - the file was created inside a directory the Session created during such
 *     a window, before the Session's last recorded activity. Programs the
 *     Session launched in the background keep writing into their own
 *     directories between tool calls (browser profiles and caches are the
 *     usual case); their files are born outside every individual call window
 *     yet clearly belong to the Session.
 * Symlinks are never followed, `.git` is skipped, and the walk is bounded so a
 * huge unrelated tree cannot stall a delete dialog. When creation time is
 * unavailable the modification time is used and the row is marked
 * `via: 'mtime'`; directory-inherited rows are marked `via: 'directory'`.
 * @param {string} root - workspace root.
 * @param {Array<{tool: string, start: number, end: number}>} intervals
 * @param {{ skip?: Set<string>, toleranceMs?: number, maxVisited?: number, maxMatches?: number, activityEnd?: number }} [options]
 * @returns {{ files: Array<{path: string, absPath: string, size: number, birthtimeMs: number|null, mtimeMs: number, via: 'birth'|'mtime'|'directory'}>, truncated: boolean, visited: number }}
 */
export function scanWorkspaceProduced(root, intervals, options = {}) {
  const { skip, toleranceMs = DEFAULT_TOLERANCE_MS, maxVisited = 250000, maxMatches = 20000, activityEnd } = options
  const result = { files: [], truncated: false, visited: 0 }
  if (typeof root !== 'string' || root === '' || !isAbsolute(root)) return result
  const rootResolved = resolve(root)
  const merged = mergeIntervals(intervals, toleranceMs)
  if (merged.length === 0) return result
  const windowStart = merged[0].start
  const windowEnd = Number.isFinite(activityEnd)
    ? Math.max(merged[merged.length - 1].end, activityEnd + toleranceMs)
    : merged[merged.length - 1].end
  try {
    if (!lstatSync(rootResolved).isDirectory()) return result
  } catch {
    return result
  }
  const skipKeys = skip instanceof Set ? skip : new Set()
  let stopped = false
  const walk = (dir, depth, inheritedOwned) => {
    if (stopped || depth > 24) return
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (stopped) return
      result.visited += 1
      if (result.visited > maxVisited) { result.truncated = true; stopped = true; return }
      const full = join(dir, entry.name)
      let st
      try { st = lstatSync(full) } catch { continue }
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) {
        if (SKIP_DIRECTORIES.has(entry.name)) continue
        let owned = inheritedOwned
        if (!owned) {
          const dirBirth = Number.isFinite(st.birthtimeMs) && st.birthtimeMs > 0 ? st.birthtimeMs : null
          if (dirBirth !== null && timeInMerged(merged, dirBirth)) owned = true
        }
        walk(full, depth + 1, owned)
        continue
      }
      if (!st.isFile()) continue
      const birth = Number.isFinite(st.birthtimeMs) && st.birthtimeMs > 0 ? st.birthtimeMs : null
      const seenAt = birth !== null ? birth : st.mtimeMs
      const insideWindow = timeInMerged(merged, seenAt)
      const insideOwnedDirectory = inheritedOwned && seenAt >= windowStart && seenAt <= windowEnd
      if (!insideWindow && !insideOwnedDirectory) continue
      const absPath = resolve(full)
      if (skipKeys.has(pathKey(absPath))) continue
      if (result.files.length >= maxMatches) { result.truncated = true; stopped = true; return }
      const rel = relative(rootResolved, absPath).split(sep).join('/')
      if (rel === '' || rel.startsWith('../')) continue
      result.files.push({
        path: rel, absPath, size: st.size, birthtimeMs: birth, mtimeMs: st.mtimeMs,
        via: insideWindow ? (birth !== null ? 'birth' : 'mtime') : 'directory',
      })
    }
  }
  walk(rootResolved, 0, false)
  result.files.sort((a, b) => a.path.localeCompare(b.path))
  return result
}
