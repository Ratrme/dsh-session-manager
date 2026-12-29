/**
 * dsh-session-manager — output tracker.
 *
 * Listens to `workspace/changes` session events and durably records each
 * turn's changed files in the plugin journal. The shipped workspace-changes
 * service appends the event just before it stores the in-memory summary, so
 * the listener defers briefly and retries until `summary(id, seq)` resolves.
 */
import { isAbsolute, resolve } from 'node:path'
import { inspectFile, isPathInside, mergeJournalTurn, readJournal, writeJournal } from './journal.js'

function delay(ms) { return new Promise((resolveDelay) => setTimeout(resolveDelay, ms)) }

/**
 * @param {object} ctx - Cordis host context.
 * @param {string} home - DSH home.
 * @returns {{onSessionEvent: (session: object, event: object) => void, idle: () => Promise<void>}}
 */
export function createOutputTracker(ctx, home) {
  const chains = new Map()

  async function handle(session, event) {
    const service = ctx.get('workspaceChanges')
    if (!service || typeof service.summary !== 'function') return
    let summary
    for (let attempt = 0; attempt < 6; attempt++) {
      try { summary = service.summary(session.id, event.seq) } catch { summary = undefined }
      if (summary) break
      await delay(attempt === 0 ? 0 : 20)
    }
    if (!summary || typeof summary.cwd !== 'string' || !Array.isArray(summary.files)) return
    const cwd = summary.cwd
    const files = []
    for (let index = 0; index < summary.files.length; index++) {
      const listed = summary.files[index]
      if (!listed || typeof listed.path !== 'string') continue
      if (isAbsolute(listed.path)) continue // workspace clean-up never reaches outside the workspace
      let absPath
      try { absPath = resolve(cwd, listed.path) } catch { continue }
      if (!isPathInside(cwd, absPath)) continue
      let action = 'touched'
      try {
        if (typeof service.diff === 'function') {
          const diff = await service.diff(session.id, event.seq, index, AbortSignal.timeout(15_000))
          if (diff && diff.kind === 'text') {
            if (diff.after === false) action = 'deleted'
            else if (diff.before === false) action = 'created'
            else action = 'modified'
          }
        }
      } catch { /* uncertain existence stays ineligible */ }
      const info = action === 'deleted' ? null : inspectFile(absPath)
      if ((action === 'created' || action === 'modified') && info === null) action = 'deleted'
      files.push({
        path: listed.path.split('\\').join('/'),
        absPath,
        action,
        hash: info && info.hash ? info.hash : null,
        size: info && Number.isFinite(info.size) ? info.size : null,
        mtimeMs: info && Number.isFinite(info.mtimeMs) ? info.mtimeMs : null,
      })
    }
    const previous = readJournal(home, session.id)
    const next = mergeJournalTurn(previous, {
      sessionId: session.id,
      turn: typeof event.data?.turn === 'number' ? event.data.turn : summary.turn,
      cwd,
      files,
    })
    writeJournal(home, next)
  }

  function onSessionEvent(session, event) {
    if (!event || event.type !== 'workspace/changes' || !session || typeof session.id !== 'string') return
    const id = session.id
    const previous = chains.get(id) ?? Promise.resolve()
    const next = previous
      .then(() => handle(session, event))
      .catch((error) => {
        try { ctx.logger?.warn?.('dsh-session-manager: 记录会话产出失败: %s', error) } catch { /* ignore */ }
      })
      .finally(() => { if (chains.get(id) === next) chains.delete(id) })
    chains.set(id, next)
  }

  async function idle() {
    await Promise.all([...chains.values()])
  }

  return { onSessionEvent, idle }
}
