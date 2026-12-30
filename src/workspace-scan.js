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
 * Walk `root` and report regular files whose creation time falls within one of
 * the tool-activity windows. Symlinks are never followed, `.git` is skipped,
 * and the walk is bounded so a huge unrelated tree cannot stall a delete
 * dialog. When creation time is unavailable the modification time is used and
 * the row is marked `via: 'mtime'` so callers can describe it as less certain.
 * @param {string} root - workspace root.
 * @param {Array<{tool: string, start: number, end: number}>} intervals
 * @param {{ skip?: Set<string>, toleranceMs?: number, maxVisited?: number, maxMatches?: number }} [options]
 * @returns {{ files: Array<{path: string, absPath: string, size: number, birthtimeMs: number|null, mtimeMs: number, via: 'birth'|'mtime'}>, truncated: boolean, visited: number }}
 */
export function scanWorkspaceProduced(root, intervals, options = {}) {
  const { skip, toleranceMs = DEFAULT_TOLERANCE_MS, maxVisited = 250000, maxMatches = 20000 } = options
  const result = { files: [], truncated: false, visited: 0 }
  if (typeof root !== 'string' || root === '' || !isAbsolute(root)) return result
  const rootResolved = resolve(root)
  const merged = mergeIntervals(intervals, toleranceMs)
  if (merged.length === 0) return result
  try {
    if (!lstatSync(rootResolved).isDirectory()) return result
  } catch {
    return result
  }
  const skipKeys = skip instanceof Set ? skip : new Set()
  let stopped = false
  const walk = (dir, depth) => {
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
        if (!SKIP_DIRECTORIES.has(entry.name)) walk(full, depth + 1)
        continue
      }
      if (!st.isFile()) continue
      const birth = Number.isFinite(st.birthtimeMs) && st.birthtimeMs > 0 ? st.birthtimeMs : null
      const seenAt = birth !== null ? birth : st.mtimeMs
      if (!timeInMerged(merged, seenAt)) continue
      const absPath = resolve(full)
      if (skipKeys.has(pathKey(absPath))) continue
      if (result.files.length >= maxMatches) { result.truncated = true; stopped = true; return }
      const rel = relative(rootResolved, absPath).split(sep).join('/')
      if (rel === '' || rel.startsWith('../')) continue
      result.files.push({
        path: rel, absPath, size: st.size, birthtimeMs: birth, mtimeMs: st.mtimeMs,
        via: birth !== null ? 'birth' : 'mtime',
      })
    }
  }
  walk(rootResolved, 0)
  result.files.sort((a, b) => a.path.localeCompare(b.path))
  return result
}
