/**
 * dsh-session-manager — host half.
 *
 * Registers an HTTP JSON API under /session-manager/api/* that drives the
 * session operations implemented in ./trash.js and ./journal.js. Deletion is
 * two-stage: "delete" moves the Session files and accounting into a plugin
 * recycle bin; permanent deletion in the bin also removes attachments and
 * caches that belong solely to that Session, plus workspace files the Session
 * created and the user confirmed. A per-turn listener records which workspace
 * files each Session creates (see ./tracker.js).
 *
 * @module @ratrme/dsh-session-manager
 */

import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { workspaceDomainSpec } from '@deepseek-ai/dsh-workspace'
import { findSessionDir, listSessions, readSessionRecord } from './core.js'
import { createOutputTracker } from './tracker.js'
import {
  autoPurgeExpired, finishRestore, listTrash, moveSessionToTrash, previewTrash, purgeTrashSelections,
  readTrashMeta, restoreSessionFiles, rollbackRestoredFiles, writeSettings,
} from './trash.js'

/** Services the host half needs. */
export const inject = ['webServer', 'workspaceRegistry', 'storageDomain', 'sessionPersistence']

/** Max JSON body bytes accepted from the API. */
const MAX_BODY = 1024 * 1024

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
  if (typeof body.id === 'string') return body.id
  return null
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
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
  // tell an actively-running agent from a finished-but-open conversation. We
  // show no per-session "running" marker and do not block deletion on whether a
  // session is merely loaded — that would force a restart to delete idle chats.
  const list = () => {
    const groups = listSessions(home)
    return groups.map((g) => ({
      workspaceId: g.workspaceId,
      path: g.path,
      title: g.title,
      // Only surface sessions that still have content on disk.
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

  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

  // The archive and pin marker sets live in the same persisted global state.
  const currentMarkers = async () => {
    if (registry) {
      const state = registry.state
      return { archived: state.archivedSessionIds ?? [], pinned: state.pinnedSessionIds ?? [] }
    }
    const d = await domain()
    const g = d.global.get()
    return { archived: g.archivedSessionIds ?? [], pinned: g.pinnedSessionIds ?? [] }
  }

  const writeMarkers = async ({ archived, pinned }) => {
    if (registry) {
      const state = registry.state
      const nextArchived = archived ?? state.archivedSessionIds ?? []
      const nextPinned = pinned ?? state.pinnedSessionIds ?? []
      if (same(state.archivedSessionIds, nextArchived) && same(state.pinnedSessionIds ?? [], nextPinned)) return
      await registry.setState({ ...state, archivedSessionIds: nextArchived, pinnedSessionIds: nextPinned })
    } else {
      const d = await domain()
      const g = d.global.get()
      const nextArchived = archived ?? g.archivedSessionIds ?? []
      const nextPinned = pinned ?? g.pinnedSessionIds ?? []
      if (same(g.archivedSessionIds, nextArchived) && same(g.pinnedSessionIds ?? [], nextPinned)) return
      await d.global.set({ ...g, archivedSessionIds: nextArchived, pinnedSessionIds: nextPinned })
    }
  }

  const currentArchived = async () => (await currentMarkers()).archived
  const writeArchived = async (nextArchived) => writeMarkers({ archived: nextArchived })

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
  // registry's own Workspace.detachSession (the official sidebar path): it runs
  // on the domain write chain, so it updates the entity's in-memory snapshot,
  // the durable workspaces table, and fires domain/changed for the sidebar.
  const detachSession = async (sessionId) => {
    if (registry) {
      const entity = (registry.list?.() ?? []).find((w) => w.sessionIds.includes(sessionId))
      if (entity) { await entity.detachSession(sessionId); return }
    }
    await removeWorkspaceAccount(sessionId)
  }

  const attachViaDomain = async (sessionId, meta) => {
    const d = await domain()
    const table = d.table && d.table('workspaces')
    if (!table) throw new Error('工作区存储不可用')
    let wsid = null
    let rec = null
    if (meta.workspaceId) {
      for (const [key, record] of table.entries()) {
        if (key === meta.workspaceId) { wsid = key; rec = record; break }
      }
    }
    if (!wsid) {
      for (const [key, record] of table.entries()) {
        if ((record.sessionIds ?? []).includes(sessionId)) { wsid = key; rec = record; break }
      }
    }
    if (!wsid) {
      const groups = listSessions(home)
      const g = groups.find((x) => (meta.workspacePath && x.path === meta.workspacePath)
        || (meta.workspaceTitle && x.title === meta.workspaceTitle))
      if (g) {
        for (const [key, record] of table.entries()) {
          if (key === g.workspaceId) { wsid = key; rec = record; break }
        }
      }
    }
    if (!wsid || !rec) throw new Error('原工作区不存在，无法还原')
    await table.put(wsid, {
      ...rec,
      sessionIds: [sessionId, ...(rec.sessionIds ?? []).filter((sid) => sid !== sessionId)],
      updatedAt: new Date().toISOString(),
    })
  }

  const workspaceInfoFor = (sessionId) => {
    const g = listSessions(home).find((x) => x.sessions.some((s) => s.id === sessionId))
    return {
      workspaceId: g?.workspaceId ?? null,
      workspaceTitle: g?.title ?? null,
      workspacePath: g?.path ?? null,
    }
  }

  /**
   * Soft-delete one Session: move its files and cache record into the plugin
   * trash, then update the live workspace accounting. If the accounting update
   * fails, files and markers are restored.
   */
  const trashSession = async (sessionId) => {
    const record = readSessionRecord(home, sessionId)
    const info = workspaceInfoFor(sessionId)
    const markersBefore = await currentMarkers()
    const meta = moveSessionToTrash(home, {
      sessionId,
      title: record?.title || null,
      cwd: record?.cwd ?? null,
      workspaceId: info.workspaceId,
      workspaceTitle: info.workspaceTitle,
      workspacePath: info.workspacePath || record?.cwd || null,
      archived: markersBefore.archived.includes(sessionId),
      pinned: markersBefore.pinned.includes(sessionId),
    })
    try {
      const now = await currentMarkers()
      await writeMarkers({
        archived: now.archived.filter((id) => id !== sessionId),
        pinned: now.pinned.filter((id) => id !== sessionId),
      })
      await detachSession(sessionId)
      ctx.emit('api-session/removed', sessionId)
    } catch (error) {
      try { await writeMarkers({ archived: markersBefore.archived, pinned: markersBefore.pinned }) } catch { /* best effort */ }
      try {
        restoreSessionFiles(home, sessionId)
        finishRestore(home, sessionId)
      } catch (rollbackError) {
        ctx.logger?.warn?.('dsh-session-manager: 移入回收站后回滚文件失败: %s', rollbackError)
      }
      throw new Error(`移入回收站失败：${errorMessage(error)}`)
    }
    return meta
  }

  /** Restore one trashed Session's files and workspace membership. */
  const restoreTrashed = async (id) => {
    const meta = readTrashMeta(home, id)
    if (!meta) throw new Error('回收站中不存在该会话')
    restoreSessionFiles(home, id)
    try {
      let attached = false
      if (registry) {
        const entities = registry.list?.() ?? []
        const entity = entities.find((w) => meta.workspaceId && w.id === meta.workspaceId)
          ?? entities.find((w) => meta.workspaceTitle && w.title === meta.workspaceTitle)
        if (entity) { await entity.attachSession(id); attached = true }
      }
      if (!attached) await attachViaDomain(id, meta)
    } catch (error) {
      const rolled = rollbackRestoredFiles(home, id)
      throw new Error(`还原失败：${errorMessage(error)}${rolled ? '' : '（文件已还原但工作区登记失败，请检查磁盘）'}`)
    }
    try {
      const now = await currentMarkers()
      const archived = now.archived.filter((sessionId) => sessionId !== id)
      if (meta.archived) archived.push(id)
      let pinned = now.pinned.filter((sessionId) => sessionId !== id)
      if (meta.pinned && !meta.archived) pinned = [id, ...pinned]
      await writeMarkers({ archived, pinned })
    } catch (error) {
      ctx.logger?.warn?.('dsh-session-manager: 还原后恢复归档/置顶状态失败: %s', error)
    }
    finishRestore(home, id)
    return meta
  }

  // One-time startup reconcile: drop folderless (ghost) sessionIds from every
  // workspace record so a previous failed delete does not keep a dead row.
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

  const runAutoPurge = () => {
    try {
      const results = autoPurgeExpired(home)
      for (const result of results) {
        if (result.ok) ctx.logger?.info?.('dsh-session-manager: 已自动清理回收站会话 %s', result.id)
        else ctx.logger?.warn?.('dsh-session-manager: 自动清理回收站会话 %s 未完成: %s', result.id, result.error || (result.warnings || []).join('; '))
      }
      return results
    } catch (error) {
      ctx.logger?.warn?.('dsh-session-manager: 自动清理回收站失败: %s', error)
      return []
    }
  }

  // Reconcile ghosts after startup, then register the output tracker and
  // retention timers. All are attached to the plugin lifetime.
  const startupTimer = setTimeout(() => {
    void reconcileGhosts().catch((error) => { ctx.logger?.warn?.('dsh-session-manager: ghost reconcile failed: %s', error) })
    runAutoPurge()
  }, 2500)
  if (typeof startupTimer.unref === 'function') startupTimer.unref()
  ctx.effect(() => () => { clearTimeout(startupTimer) }, 'dsh-session-manager: startup reconcile')

  const retentionTimer = setInterval(() => { runAutoPurge() }, 30 * 60 * 1000)
  if (typeof retentionTimer.unref === 'function') retentionTimer.unref()
  ctx.effect(() => () => { clearInterval(retentionTimer) }, 'dsh-session-manager: trash retention timer')

  const tracker = createOutputTracker(ctx, home)
  ctx.on('session/event', (session, event) => { tracker.onSessionEvent(session, event) })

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
        if (registry && archived) {
          await registry.archiveSession(id)
        } else {
          const current = await currentArchived()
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
        try {
          await trashSession(id)
          sendJson(res, 200, { ok: true, trashed: true, warnings: [], data: list() })
        } catch (error) {
          sendJson(res, 409, { ok: false, error: errorMessage(error) })
        }
      },
    },
    {
      method: 'POST',
      path: '/session-manager/api/deleteArchived',
      async handler(req, res) {
        const body = await readBody(req)
        const workspaceId = body?.workspaceId
        const archived = await currentArchived()
        let candidates
        if (workspaceId === undefined) {
          candidates = [...archived]
        } else {
          const ws = listSessions(home).find((g) => g.workspaceId === workspaceId)
          const ids = new Set((ws?.sessions ?? []).map((s) => s.id))
          candidates = archived.filter((id) => ids.has(id))
        }
        const affected = []
        const warnings = []
        for (const id of candidates) {
          try { await trashSession(id); affected.push(id) }
          catch (error) { warnings.push(`${id}: ${errorMessage(error)}`) }
        }
        sendJson(res, 200, { ok: true, affected, warnings, data: list() })
      },
    },
    {
      method: 'GET',
      path: '/session-manager/api/trash',
      async handler(req, res) {
        runAutoPurge()
        sendJson(res, 200, { ok: true, data: listTrash(home) })
      },
    },
    {
      method: 'POST',
      path: '/session-manager/api/trash/settings',
      async handler(req, res) {
        const body = await readBody(req)
        try {
          writeSettings(home, { retentionDays: body?.retentionDays })
        } catch (error) {
          sendJson(res, 400, { ok: false, error: errorMessage(error) })
          return
        }
        runAutoPurge()
        sendJson(res, 200, { ok: true, data: listTrash(home) })
      },
    },
    {
      method: 'POST',
      path: '/session-manager/api/trash/preview',
      async handler(req, res) {
        const body = await readBody(req)
        const ids = Array.isArray(body?.ids) ? body.ids.filter((id) => typeof id === 'string' && id !== '') : []
        if (ids.length === 0) { sendJson(res, 400, { ok: false, error: 'ids required' }); return }
        const entries = previewTrash(home, ids)
        sendJson(res, 200, { ok: true, data: { entries } })
      },
    },
    {
      method: 'POST',
      path: '/session-manager/api/trash/purge',
      async handler(req, res) {
        const body = await readBody(req)
        const selections = Array.isArray(body?.selections) ? body.selections : []
        const cleaned = selections
          .filter((selection) => selection && typeof selection.id === 'string' && selection.id !== '')
          .map((selection) => ({
            id: selection.id,
            files: Array.isArray(selection.files) ? selection.files.filter((p) => typeof p === 'string' && p !== '') : [],
          }))
        if (cleaned.length === 0) { sendJson(res, 400, { ok: false, error: 'selections required' }); return }
        const results = purgeTrashSelections(home, cleaned)
        sendJson(res, 200, { ok: results.every((result) => result.ok), results, data: list() })
      },
    },
    {
      method: 'POST',
      path: '/session-manager/api/trash/restore',
      async handler(req, res) {
        const body = await readBody(req)
        const id = sessionIdFrom(body)
        if (!id) { sendJson(res, 400, { ok: false, error: 'id required' }); return }
        try {
          const meta = await restoreTrashed(id)
          sendJson(res, 200, { ok: true, data: list(), restored: meta.sessionId })
        } catch (error) {
          sendJson(res, 409, { ok: false, error: errorMessage(error) })
        }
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
          catch (error) { sendJson(res, 500, { ok: false, error: errorMessage(error) }) }
        })()
      },
    }), `dsh-session-manager: ${route.path}`)
  }
}
