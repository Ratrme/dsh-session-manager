/**
 * dsh-session-manager — host half.
 *
 * Registers an HTTP JSON API under /session-manager/api/* that drives the
 * session operations implemented in ./core.js. Unarchive/delete have no public
 * `WorkspaceRegistry` method, so the adapter syncs the live registry's
 * in-memory domain state through its runtime-accessible `setState`, which both
 * persists the durable domain global and fires `domain/changed`; the workspace
 * feed republishes from that, so the left sidebar updates live.
 *
 * @module @ratrme/dsh-session-manager
 */

import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { workspaceDomainSpec } from '@deepseek-ai/dsh-workspace'
import {
  listSessions,
  deleteSessionFiles,
  readSessionRecord,
  findSessionDir,
} from './core.js'

/** Services the host half needs. */
export const inject = ['webServer', 'workspaceRegistry', 'storageDomain', 'sessionPersistence']

/** Max JSON body bytes accepted from the API. */
const MAX_BODY = 256 * 1024

/** @param {import('node:http').IncomingMessage} req */
function readBody(req) {
  return new Promise((resolve, reject) => {
    if (req.method !== 'POST' && req.method !== 'PUT') { resolve(null); return }
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) { resolve(null); return }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
      catch { reject(new Error('invalid JSON body')) }
    })
    req.on('error', reject)
  })
}

/** @param {import('node:http').ServerResponse} res */
function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(payload))
}

/** Read a `sessionId` from a decoded body, tolerating a straight string. */
function sessionIdFrom(body) {
  if (body == null) return null
  if (typeof body === 'string') return body
  if (typeof body.sessionId === 'string') return body.sessionId
  return null
}

/**
 * Apply the host half.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  const home = dshHomePath()
  const registry = ctx.get('workspaceRegistry')
  // Reuse the workspace domain the registry already opened. Calling
  // `storageDomain.open` a second time on the same name is refused with
  // `DomainError('already-open')`; `storageDomain.get` returns the live handle.
  let domainPromise
  const domain = () => {
    if (!domainPromise) {
      domainPromise = (async () => {
        const existing = ctx.storageDomain.get(workspaceDomainSpec.name)
        if (existing) return existing
        const opened = await ctx.storageDomain.open(workspaceDomainSpec)
        ctx.effect(() => () => { opened.close() }, 'dsh-session-manager: workspace domain')
        return opened
      })()
    }
    return domainPromise
  }

  // `sessions.list()` returns every session loaded in the host, so it cannot
  // tell an actively-running agent from a finished-but-open conversation; the
  // precise "running" bit lives in the client agent controller, not on the
  // Session object. We therefore show no per-session "running" marker, and we
  // do not block deletion on whether a session is merely loaded — that would
  // force a restart to delete archived/idle conversations.
  const list = () => {
    const groups = listSessions(home)
    return groups.map((g) => ({
      workspaceId: g.workspaceId,
      path: g.path,
      title: g.title,
      // Only surface sessions that still have content on disk: a session left
      // behind by a prior failed delete keeps an accounting row but no folder,
      // and should not reappear in the list.
      sessions: g.sessions
        .filter((s) => findSessionDir(home, g.path, s.id) !== null)
        .map((s) => ({
          id: s.id,
          title: s.title,
          createdAt: s.createdAt,
          cwd: s.cwd,
          archived: s.archived,
        })),
    }))
  }

  // Project the archive set through the registry's own state (the source it
  // persists and republishes on `domain/changed`), falling back to the domain
  // handle when no registry is mounted.
  const currentArchived = async () => {
    if (registry) return registry.state.archivedSessionIds
    const d = await domain()
    return d.global.get().archivedSessionIds
  }

  const writeArchived = async (nextArchived) => {
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
    if (registry) {
      const state = registry.state
      if (same(state.archivedSessionIds, nextArchived)) return
      await registry.setState({ ...state, archivedSessionIds: nextArchived })
    } else {
      const d = await domain()
      const g = d.global.get()
      if (same(g.archivedSessionIds, nextArchived)) return
      await d.global.set({ ...g, archivedSessionIds: nextArchived })
    }
  }

  const removeWorkspaceAccount = async (sessionId) => {
    const d = await domain()
    if (!d.table || !d.table('workspaces')) return
    const table = d.table('workspaces')
    for (const [wsid, record] of table.entries()) {
      if ((record.sessionIds ?? []).includes(sessionId)) {
        await table.put(wsid, {
          ...record,
          sessionIds: record.sessionIds.filter((sid) => sid !== sessionId),
          updatedAt: new Date().toISOString(),
        })
        return
      }
    }
  }

  // Drop one session from the workspace registry's live accounting. Prefer the
  // registry's own `Workspace.detachSession` (the path the official sidebar
  // uses): it runs on the domain write chain, so it updates the entity's
  // in-memory snapshot, the durable workspaces table, and fires `domain/changed`
  // for the sidebar — no restart needed. Falls back to the domain-handle write
  // when there is no registry mounted or the session is not currently accounted.
  const detachSession = async (sessionId) => {
    if (registry) {
      const entity = (registry.list?.() ?? []).find((w) => w.sessionIds.includes(sessionId))
      if (entity) { await entity.detachSession(sessionId); return }
    }
    await removeWorkspaceAccount(sessionId)
  }

  // One-time startup reconcile: drop folderless (ghost) sessionIds from every
  // workspace record. Sessions left behind by a prior failed delete retained
  // their accounting row while their folder was lost, so they kept reappearing
  // in the list; the registry's bootstrap does not prune them. This runs through
  // the already-open domain handle (never a second `open`), so it respects the
  // registry's connection and fires `domain/changed` for the sidebar.
  const reconcileGhosts = async () => {
    const d = await domain()
    if (!d.table || !d.table('workspaces')) return
    const table = d.table('workspaces')
    for (const [wsid, record] of table.entries()) {
      const kept = (record.sessionIds ?? []).filter((sid) => findSessionDir(home, record.path, sid) !== null)
      if (kept.length === (record.sessionIds ?? []).length) continue
      await table.put(wsid, { ...record, sessionIds: kept, updatedAt: new Date().toISOString() })
    }
  }
  void reconcileGhosts().catch((error) => { ctx.logger.warn('dsh-session-manager: ghost reconcile failed: %s', error) })

  const routes = [
    {
      method: 'GET',
      path: '/session-manager/api/list',
      async handler(req, res) { sendJson(res, 200, { ok: true, data: list() }) },
    },
    {
      method: 'POST',
      path: '/session-manager/api/archive',
      async handler(req, res) {
        const body = await readBody(req)
        const id = sessionIdFrom(body)
        if (!id) { sendJson(res, 400, { ok: false, error: 'sessionId required' }); return }
        const archived = body != null && typeof body === 'object' ? body.archived !== false : true
        const current = await currentArchived()
        if (registry && archived) {
          await registry.archiveSession(id)
        } else {
          const next = archived
            ? [...current.filter((x) => x !== id), id]
            : current.filter((x) => x !== id)
          await writeArchived(next)
        }
        sendJson(res, 200, { ok: true, data: list() })
      },
    },
    {
      method: 'POST',
      path: '/session-manager/api/unarchive',
      async handler(req, res) {
        const body = await readBody(req)
        const id = sessionIdFrom(body)
        if (!id) { sendJson(res, 400, { ok: false, error: 'sessionId required' }); return }
        const current = await currentArchived()
        await writeArchived(current.filter((x) => x !== id))
        sendJson(res, 200, { ok: true, data: list() })
      },
    },
    {
      method: 'POST',
      path: '/session-manager/api/delete',
      async handler(req, res) {
        const body = await readBody(req)
        const id = sessionIdFrom(body)
        if (!id) { sendJson(res, 400, { ok: false, error: 'sessionId required' }); return }
        // Deleting is the owner's call; do not hard-block a session merely
        // because a Session object is still loaded in the host (that would force
        // a restart to delete archived/idle conversations). The plugin removes
        // the content tree, the workspace accounting, and the archive entry;
        // a live Session object keeps only an in-memory log and is not
        // re-persisted unless the session is resumed.
        const meta = readSessionRecord(home, id)
        const warnings = deleteSessionFiles(home, id, meta?.cwd)
        const current = await currentArchived()
        await writeArchived(current.filter((sid) => sid !== id))
        await detachSession(id)
        // Tell the session-controller to drop this id from the sidebar catalog,
        // so a deleted session does not linger as an "Ungrouped" entry that then
        // fails to load its history (session-not-found).
        ctx.emit('api-session/removed', id)
        sendJson(res, 200, { ok: true, warnings, data: list() })
      },
    },
    {
      method: 'POST',
      path: '/session-manager/api/deleteArchived',
      async handler(req, res) {
        const body = await readBody(req)
        const workspaceId = body?.workspaceId
        const archived = await currentArchived()
        let affected
        if (workspaceId === undefined) {
          affected = [...archived]
        } else {
          const ws = listSessions(home).find((g) => g.workspaceId === workspaceId)
          const ids = new Set((ws?.sessions ?? []).map((s) => s.id))
          affected = archived.filter((id) => ids.has(id))
        }
        const warnings = []
        for (const id of affected) {
          const meta = readSessionRecord(home, id)
          warnings.push(...deleteSessionFiles(home, id, meta?.cwd))
          await detachSession(id)
          ctx.emit('api-session/removed', id)
        }
        await writeArchived(archived.filter((id) => !affected.includes(id)))
        sendJson(res, 200, { ok: true, affected, warnings, data: list() })
      },
    },
  ]

  for (const route of routes) {
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path: route.path,
      handler: (req, res) => {
        void (async () => {
          if (req.method !== route.method) { sendJson(res, 405, { ok: false, error: `expected ${route.method}` }); return }
          try { await route.handler(req, res) }
          catch (error) { sendJson(res, 500, { ok: false, error: String(error) }) }
        })()
      },
    }), `dsh-session-manager: ${route.path}`)
  }
}
