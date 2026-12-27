/**
 * dsh-session-manager — pure domain transforms (no filesystem, no host ctx).
 *
 * These functions are the white-box-testable core: they take a detached
 * workspace-domain state (the shape of `storages/workspace.json`) and the
 * per-session metadata reader, and produce either a read projection or the
 * next state for a mutation. `core.js` (the fs layer) and `index.js` (the host
 * adapter) both build on them.
 *
 * State shape:
 *   { initialized, workspaceIds, archivedSessionIds, workspaces:
 *       { <wsid>: { path, title, sessionIds, createdAt, updatedAt } } }
 */

/** Brand-free helpers; the plugins pass these through from ./core.js. */
export { workspaceDirName } from './paths.js'

/** @returns {ReturnType<typeof defaultState>} */
export function defaultState() {
  return { initialized: false, workspaceIds: [], archivedSessionIds: [], workspaces: {} }
}

/** Deep-clone a state (cheap; state is small). */
function clone(state) {
  return {
    initialized: state.initialized,
    workspaceIds: [...state.workspaceIds],
    archivedSessionIds: [...state.archivedSessionIds],
    workspaces: Object.fromEntries(
      Object.entries(state.workspaces).map(([id, r]) => [id, { ...r, sessionIds: [...(r.sessionIds ?? [])] }]),
    ),
  }
}

/**
 * Project the session list, grouped by workspace in registry order, with
 * archive membership resolved from the global archived set.
 * @param {ReturnType<typeof defaultState>} state - detached workspace state.
 * @param {(sessionId: string) => { title: string | null; cwd: string | undefined; createdAt: number | null } | null} readMeta
 * @returns {Array<{ workspaceId: string; path: string; title: string; sessions: Array<{ id: string; title: string | null; createdAt: number | null; cwd: string | null; archived: boolean }> }>}
 */
export function listSessionsFrom(state, readMeta) {
  const archived = new Set(state.archivedSessionIds)
  return state.workspaceIds
    .map((id) => ({ id, record: state.workspaces[id] }))
    .filter(({ record }) => record !== undefined)
    .map(({ id, record }) => ({
      workspaceId: id,
      path: record.path,
      title: record.title,
      sessions: (record.sessionIds ?? []).map((sessionId) => {
        const meta = readMeta(sessionId)
        return {
          id: sessionId,
          title: meta?.title ?? null,
          createdAt: meta?.createdAt ?? null,
          cwd: meta?.cwd ?? null,
          archived: archived.has(sessionId),
        }
      }),
    }))
}

/**
 * Set the archived membership of one session and return the next state.
 * @returns {{ state: ReturnType<typeof defaultState>; archivedSessionIds: string[] }}
 */
export function applySetArchived(state, sessionId, archived) {
  const next = clone(state)
  const set = new Set(next.archivedSessionIds)
  if (archived) set.add(sessionId)
  else set.delete(sessionId)
  next.archivedSessionIds = [...set]
  return { state: next, archivedSessionIds: next.archivedSessionIds }
}

/**
 * Remove a session from accounting (workspace `sessionIds` and the global
 * archived set). File removal is the caller's job (it needs the cwd/filesystem).
 * @returns {{ state: ReturnType<typeof defaultState>; found: boolean }}
 */
export function applyDeleteSession(state, sessionId) {
  const next = clone(state)
  let found = false
  for (const id of Object.keys(next.workspaces)) {
    const record = next.workspaces[id]
    const before = record.sessionIds ?? []
    if (!before.includes(sessionId)) continue
    found = true
    record.sessionIds = before.filter((sid) => sid !== sessionId)
    record.updatedAt = new Date().toISOString()
    break
  }
  const wasArchived = next.archivedSessionIds.includes(sessionId)
  if (wasArchived) {
    next.archivedSessionIds = next.archivedSessionIds.filter((sid) => sid !== sessionId)
  }
  return { state: next, found: found || wasArchived }
}

/**
 * Batch-unarchive or batch-delete every archived session, optionally scoped to
 * one workspace. `mode === 'unarchive'` restores archive membership only;
 * `mode === 'delete'` removes the session entirely (accounting + files).
 * @returns {{ state: ReturnType<typeof defaultState>; affected: string[] }}
 */
export function applyBatchArchived(state, mode, workspaceId) {
  const next = clone(state)
  const scope = new Set(workspaceId === undefined ? Object.keys(next.workspaces) : [workspaceId])
  const affectedIds = new Set()
  if (workspaceId === undefined) {
    for (const id of next.archivedSessionIds) affectedIds.add(id)
  } else {
    for (const id of next.archivedSessionIds) {
      for (const wsid of scope) {
        if ((next.workspaces[wsid]?.sessionIds ?? []).includes(id)) affectedIds.add(id)
      }
    }
  }
  const ids = [...affectedIds]
  if (mode === 'unarchive') {
    const keep = new Set(next.archivedSessionIds.filter((id) => !ids.includes(id)))
    next.archivedSessionIds = [...keep]
    return { state: next, affected: ids }
  }
  for (const id of ids) {
    for (const wsid of Object.keys(next.workspaces)) {
      const record = next.workspaces[wsid]
      if ((record.sessionIds ?? []).includes(id)) {
        record.sessionIds = record.sessionIds.filter((sid) => sid !== id)
        record.updatedAt = new Date().toISOString()
      }
    }
  }
  next.archivedSessionIds = next.archivedSessionIds.filter((id) => !ids.includes(id))
  return { state: next, affected: ids }
}

export const __domain = { clone }
