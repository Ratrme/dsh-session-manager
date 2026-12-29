/**
 * dsh-session-manager — fs-backed session/workspace store (host side).
 *
 * Thin filesystem adapter over the local DeepSeek Harness home. Reads and
 * writes the authoritative workspace domain (`storages/workspace.json`), reads
 * the per-session project cache, and performs the destructive session file
 * operations. All state transformations live in the pure `./domain.js`
 * (white-box testable); this module only mediates the filesystem.
 *
 * @module @ratrme/dsh-session-manager/core
 */
import { readFileSync, existsSync, rmSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import {
  defaultState,
  listSessionsFrom,
  applySetArchived,
  applyDeleteSession,
  applyBatchArchived,
} from './domain.js'
import { workspaceDirName, encodeSegment } from './paths.js'

/** Workspace domain file relative to the Harness home. */
export const WORKSPACE_FILE = join('storages', 'workspace.json')
/** Per-session project cache directory relative to the Harness home. */
export const PROJCACHE_DIR = join('storages', 'session_projcache', 'sessions')
/** Session content tree relative to the Harness home. */
export const SESSIONS_DIR = 'sessions'

export { workspaceDirName, encodeSegment }

/** Read the detached workspace domain state from the home directory. */
export function readDomain(home) {
  const file = join(home, WORKSPACE_FILE)
  if (!existsSync(file)) return { ...defaultState(), file }
  const json = JSON.parse(readFileSync(file, 'utf8'))
  const global = json?.global ?? {}
  const tables = json?.tables ?? {}
  const envs = tables.environments ?? {}
  // Workspace domain v3 moved each workspace's directory into its default
  // environment resource. Projects that resolve the path from the workspace
  // record would otherwise lose it; expose the environment directory as
  // `path` for both v2 and v3 data.
  const workspaces = {}
  for (const [id, record] of Object.entries(tables.workspaces ?? {})) {
    let path = record?.path
    if (!path && record?.defaultEnvironmentId) {
      const resource = (envs[record.defaultEnvironmentId]?.resources ?? []).find((r) => r?.kind === 'dir' && typeof r.path === 'string')
      if (resource) path = resource.path
    }
    workspaces[id] = path === undefined ? record : { ...record, path }
  }
  return {
    initialized: global.initialized === true,
    workspaceIds: global.workspaceIds ?? [],
    archivedSessionIds: global.archivedSessionIds ?? [],
    workspaces,
    file,
  }
}

/** Persist the detached workspace domain state (writes workspace.json). */
export function writeDomain(home, state) {
  const file = state.file ?? join(home, WORKSPACE_FILE)
  const json = {
    unit: { name: 'workspace', version: 2 },
    global: {
      initialized: state.initialized,
      workspaceIds: state.workspaceIds,
      archivedSessionIds: state.archivedSessionIds,
    },
    tables: { workspaces: state.workspaces },
  }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`, 'utf8')
}

/** Read the metadata/identity for one session from the project cache. */
export function readSessionRecord(home, sessionId) {
  const file = join(home, PROJCACHE_DIR, `${sessionId}.json`)
  if (!existsSync(file)) return null
  try {
    const json = JSON.parse(readFileSync(file, 'utf8'))
    const record = json?.record ?? {}
    const rows = record.rows ?? {}
    return {
      title: rows.title?.val ?? null,
      cwd: record.identity?.cwd,
      createdAt: record.identity?.createdAt ?? null,
    }
  } catch {
    return { title: null, cwd: undefined, createdAt: null }
  }
}

/** Build a live summary of every session, grouped by workspace. */
export function listSessions(home) {
  return listSessionsFrom(readDomain(home), (sessionId) => readSessionRecord(home, sessionId))
}

/** Absolute path to a session's content directory, or null when absent. */
export function sessionDir(home, cwd, sessionId) {
  const project = cwd === undefined || cwd === null ? '_no-cwd' : workspaceDirName(cwd)
  const dir = join(home, SESSIONS_DIR, project, encodeSegment(sessionId))
  return existsSync(dir) ? dir : null
}

/**
 * Locate a session's content directory robustly. The canonical project path is
 * derived from the session's `cwd` via {@link workspaceDirName}; when that is
 * unavailable or does not match the folder actually on disk (the projcache row
 * may carry no/outdated `cwd`), scan every project directory under the session
 * root for one whose name is the session id. Session ids (`session-<uuid>`)
 * are globally unique after {@link encodeSegment}, so the basename match is
 * unambiguous. This is what makes deletion actually remove the folder — DSH's
 * workspace registry re-discovers on-disk sessions at startup, so a folder left
 * behind resurrects the session in the list.
 * @returns the session directory path that exists, or null.
 */
export function findSessionDir(home, cwd, sessionId) {
  const canonical = sessionDir(home, cwd, sessionId)
  if (canonical !== null) return canonical
  const root = join(home, SESSIONS_DIR)
  if (!existsSync(root)) return null
  const encoded = encodeSegment(sessionId)
  if (existsSync(join(root, encoded))) return join(root, encoded)
  let projects
  try { projects = readdirSync(root) } catch { return null }
  for (const project of projects) {
    const candidate = join(root, project, encoded)
    if (existsSync(candidate)) return candidate
  }
  return null
}

/** Delete the session content tree and project-cache row (best-effort). */
export function deleteSessionFiles(home, sessionId, cwd) {
  const warnings = []
  const dir = findSessionDir(home, cwd, sessionId)
  if (dir) {
    try { rmSync(dir, { recursive: true, force: true }) }
    catch (error) { warnings.push(`content tree ${dir}: ${String(error)}`) }
  } else {
    warnings.push(`content tree for session ${sessionId} not found`)
  }
  const cache = join(home, PROJCACHE_DIR, `${sessionId}.json`)
  if (existsSync(cache)) {
    try { rmSync(cache, { force: true }) }
    catch (error) { warnings.push(`cache row ${cache}: ${String(error)}`) }
  }
  return warnings
}

/** Set one session's archived membership, durably. */
export function setArchived(home, sessionId, archived) {
  const state = readDomain(home)
  const { state: next, archivedSessionIds } = applySetArchived(state, sessionId, archived)
  writeDomain(home, { ...next, file: state.file })
  return { ok: true, archivedSessionIds }
}

/** Remove one session from every accounting structure and its files. */
export function deleteSession(home, sessionId, cwd) {
  const state = readDomain(home)
  const { state: next, found } = applyDeleteSession(state, sessionId)
  const warnings = deleteSessionFiles(home, sessionId, cwd)
  writeDomain(home, { ...next, file: state.file })
  return { ok: found || warnings.length === 0, warnings, live: false }
}

/** Batch-unarchive or batch-delete archived sessions, optionally by workspace. */
export function batchArchived(home, mode, workspaceId) {
  const state = readDomain(home)
  const { state: next, affected } = applyBatchArchived(state, mode, workspaceId)
  const warnings = []
  if (mode !== 'unarchive') {
    for (const id of affected) {
      const meta = readSessionRecord(home, id)
      warnings.push(...deleteSessionFiles(home, id, meta?.cwd))
    }
  }
  writeDomain(home, { ...next, file: state.file })
  return { ok: true, affected, warnings }
}

/** Whether any on-disk trace of a session exists. */
export function hasSessionFiles(home, sessionId, cwd) {
  return findSessionDir(home, cwd, sessionId) !== null
    || existsSync(join(home, PROJCACHE_DIR, `${sessionId}.json`))
}

export const __test = { workspaceDirName, encodeSegment }
