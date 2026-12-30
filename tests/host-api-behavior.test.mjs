import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { zstdCompressSync } from 'node:zlib'
import { inspectFile, mergeJournalTurn, writeJournal } from '../src/journal.js'
import { workspaceDirName } from '../src/core.js'

const SESSION = 'session-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function writeFile(path, text) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  return path
}

function writeWorkspace(home, workspace) {
  writeFile(join(home, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 3 },
    global: { initialized: true, workspaceIds: ['ws-1'], archivedSessionIds: [], pinnedSessionIds: [] },
    tables: {
      workspaces: {
        'ws-1': { title: 'deeepseek', defaultEnvironmentId: 'env-1', sessionIds: [SESSION], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      },
      environments: {
        'env-1': { resources: [{ kind: 'dir', path: workspace }], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      },
    },
  }))
}

function writeProjectCache(home, cwd, title) {
  writeFile(join(home, 'storages', 'session_projcache', 'sessions', `${SESSION}.json`), JSON.stringify({
    version: 7,
    record: { identity: { cwd, createdAt: 1700000000000, formatVersion: 4 }, rows: { title: { val: title } } },
  }))
}

function fakeRequest(method, body) {
  const req = {
    method,
    on(event, callback) {
      if (event === 'data' && body !== undefined) {
        const text = typeof body === 'string' ? body : JSON.stringify(body)
        process.nextTick(() => callback(Buffer.from(text)))
      }
      if (event === 'end') process.nextTick(() => callback())
      return req
    },
    destroy() {},
  }
  return req
}

function fakeResponse() {
  let done
  const promise = new Promise((resolveDone) => { done = resolveDone })
  const res = {
    status: null,
    body: null,
    writeHead(status) { this.status = status },
    end(text) { this.body = text; done({ status: this.status, json: JSON.parse(text) }) },
  }
  return { res, done: promise }
}

/** Load a copy of the real host entry with the two DSH-only imports stubbed. */
async function loadHost(t, home) {
  const root = mkdtempSync(join(tmpdir(), 'dshsm-host-'))
  t.after(() => { try { rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ } })
  const pluginDir = join(root, 'plugin')
  cpSync(join(REPO_ROOT, 'src'), join(pluginDir, 'src'), { recursive: true })
  cpSync(join(REPO_ROOT, 'package.json'), join(pluginDir, 'package.json'))
  const homePkg = join(pluginDir, 'node_modules', '@deepseek-ai', 'dsh-home-paths')
  writeFile(join(homePkg, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-home-paths', type: 'module', exports: './index.js' }))
  writeFile(join(homePkg, 'index.js'), "export function dshHomePath() { return process.env.DSH_TEST_HOME }\n")
  const wsPkg = join(pluginDir, 'node_modules', '@deepseek-ai', 'dsh-workspace')
  writeFile(join(wsPkg, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-workspace', type: 'module', exports: './index.js' }))
  writeFile(join(wsPkg, 'index.js'), "export const workspaceDomainSpec = { name: 'workspace' }\n")
  process.env.DSH_TEST_HOME = home
  return import(pathToFileURL(join(pluginDir, 'src', 'index.js')).href + '?' + Math.random().toString(36).slice(2))
}

function createFakeContext() {
  const routes = new Map()
  const listeners = new Map()
  const emitted = []
  const disposers = []
  const state = { archivedSessionIds: [SESSION], pinnedSessionIds: [] }
  const entity = {
    id: 'ws-1',
    title: 'deeepseek',
    sessionIds: [SESSION],
    async detachSession(id) { this.sessionIds = this.sessionIds.filter((x) => x !== id) },
    async attachSession(id) { if (!this.sessionIds.includes(id)) this.sessionIds = [id, ...this.sessionIds] },
  }
  const registry = {
    state,
    list() { return [entity] },
    async setState(next) { Object.assign(state, next) },
    async archiveSession(id) { if (!state.archivedSessionIds.includes(id)) state.archivedSessionIds = [...state.archivedSessionIds, id] },
  }
  const emptyTable = { entries() { return [][Symbol.iterator]() }, get() { return undefined }, put: async () => {} }
  const fakeDomain = {
    table() { return emptyTable },
    global: { get() { return { archivedSessionIds: [], pinnedSessionIds: [] } }, set: async () => {} },
  }
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') return registry
      if (name === 'workspaceChanges') return undefined
      return undefined
    },
    storageDomain: { get() { return fakeDomain }, open: async () => fakeDomain },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return dispose },
    on(event, fn) { listeners.set(event, [...(listeners.get(event) ?? []), fn]) },
    emit(event, ...args) { emitted.push({ event, args }) },
    logger: { warn() {}, info() {} },
    webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } },
  }
  async function call(method, path, body) {
    const route = routes.get(path)
    assert.ok(route, `route ${path} should be registered`)
    assert.equal(route.kind, 'exact')
    const { res, done } = fakeResponse()
    await route.handler(fakeRequest(method, body), res)
    return done
  }
  function dispose() { for (const fn of disposers.reverse()) { try { fn() } catch { /* ignore */ } } }
  return { ctx, registry, entity, state, emitted, call, dispose, listeners }
}

test('host entry serves trash APIs and soft-delete/restore/purge lifecycle', async (t) => {
  const home = join(mkdtempSync(join(tmpdir(), 'dshsm-home-')), 'home')
  const workspace = join(mkdtempSync(join(tmpdir(), 'dshsm-ws-')), 'workspace')
  t.after(() => { try { rmSync(join(home, '..'), { recursive: true, force: true }); rmSync(join(workspace, '..'), { recursive: true, force: true }) } catch { /* ignore */ } })
  const output = writeFile(join(workspace, 'out', 'only.txt'), 'created output')
  writeWorkspace(home, workspace)
  writeProjectCache(home, workspace, '接口测试会话')
  const sessionDir = join(home, 'sessions', workspaceDirName(workspace), SESSION)
  writeFile(join(sessionDir, 'session.v4.jsonl.zstd'), Buffer.concat([
    zstdCompressSync(Buffer.from(JSON.stringify({ type: 'tool/call', data: { name: 'write', arguments: JSON.stringify({ file_path: 'legacy/doc.md', content: 'x' }) } }) + '\n')),
  ]))
  writeFile(join(sessionDir, 'extra.bin'), 'payload')
  const legacy = writeFile(join(workspace, 'legacy', 'doc.md'), 'from log')
  writeJournal(home, mergeJournalTurn(null, {
    sessionId: SESSION, turn: 1, cwd: workspace,
    files: [{ path: 'out/only.txt', absPath: output, action: 'created', hash: inspectFile(output).hash, size: 15, mtimeMs: 1 }],
  }))

  const mod = await loadHost(t, home)
  const f = createFakeContext()
  mod.apply(f.ctx)
  t.after(() => { f.dispose(); delete process.env.DSH_TEST_HOME })

  // Read projections now expose the environment directory path for v3 data.
  const list1 = await f.call('GET', '/session-manager/api/list')
  assert.equal(list1.status, 200)
  assert.equal(list1.json.ok, true)
  assert.equal(list1.json.data[0].path, workspace)
  assert.equal(list1.json.data[0].sessions[0].archived, false)

  const trash0 = await f.call('GET', '/session-manager/api/trash')
  assert.equal(trash0.json.data.retentionDays, undefined)
  assert.deepEqual(trash0.json.data.items, [])

  // "Delete" is now a soft delete.
  const del = await f.call('POST', '/session-manager/api/delete', { sessionId: SESSION })
  assert.equal(del.status, 200)
  assert.equal(del.json.ok, true)
  assert.equal(del.json.trashed, true)
  assert.equal(existsSync(sessionDir), false)
  assert.equal(existsSync(join(home, 'session-manager', 'trash', SESSION, 'session', 'extra.bin')), true)
  assert.deepEqual(f.state.archivedSessionIds, [])
  assert.deepEqual(f.state.pinnedSessionIds, [])
  assert.equal(f.entity.sessionIds.includes(SESSION), false)
  assert.ok(f.emitted.some((e) => e.event === 'api-session/removed' && e.args[0] === SESSION))

  const trash1 = await f.call('GET', '/session-manager/api/trash')
  assert.equal(trash1.json.data.items.length, 1)
  assert.equal(trash1.json.data.items[0].title, '接口测试会话')
  assert.equal(trash1.json.data.items[0].archived, true)

  const preview = await f.call('POST', '/session-manager/api/trash/preview', { ids: [SESSION] })
  assert.equal(preview.status, 200)
  const files = preview.json.data.entries[0].workspaceFiles
  const tracked = files.find((x) => x.path === 'out/only.txt')
  assert.equal(tracked.selected, true)
  assert.equal(tracked.source, 'journal')
  const inferred = files.find((x) => x.path === 'legacy/doc.md')
  assert.equal(inferred.source, 'log')
  assert.equal(inferred.selected, false)
  assert.equal('absPath' in tracked, false)

  // A large selection (tens of thousands of workspace paths) can exceed 1 MB
  // of JSON; the API must keep accepting it instead of dropping the request.
  const bigPreview = await f.call('POST', '/session-manager/api/trash/preview', {
    ids: [SESSION], padding: 'x'.repeat(1100000),
  })
  assert.equal(bigPreview.status, 200)
  assert.equal(bigPreview.json.data.entries.length, 1)

  // Restore brings files, workspace membership, and archive/pin markers back.
  const restored = await f.call('POST', '/session-manager/api/trash/restore', { id: SESSION })
  assert.equal(restored.status, 200)
  assert.equal(restored.json.ok, true)
  assert.equal(existsSync(sessionDir), true)
  assert.equal(readFileSync(join(sessionDir, 'extra.bin'), 'utf8'), 'payload')
  assert.equal(f.entity.sessionIds.includes(SESSION), true)
  assert.deepEqual(f.state.archivedSessionIds, [SESSION])
  assert.deepEqual(f.state.pinnedSessionIds, [])
  assert.equal((await f.call('GET', '/session-manager/api/trash')).json.data.items.length, 0)
  assert.equal((await f.call('GET', '/session-manager/api/list')).json.data[0].sessions[0].id, SESSION)

  // Archive again, delete again, then permanently purge with only the tracked file selected.
  await f.call('POST', '/session-manager/api/archive', { sessionId: SESSION })
  await f.call('POST', '/session-manager/api/delete', { sessionId: SESSION })
  const purge = await f.call('POST', '/session-manager/api/trash/purge', {
    selections: [{ id: SESSION, files: ['out/only.txt'] }],
  })
  assert.equal(purge.status, 200)
  assert.equal(purge.json.ok, true)
  assert.equal(purge.json.results[0].ok, true)
  assert.equal(purge.json.results[0].deletedFiles.includes('out/only.txt'), true)
  assert.equal(existsSync(output), false)
  assert.equal(existsSync(join(workspace, 'out')), false)
  assert.equal(existsSync(legacy), true, 'unchecked legacy candidate is kept')
  assert.equal(existsSync(join(home, 'session-manager', 'trash', SESSION)), false)
  assert.equal((await f.call('GET', '/session-manager/api/trash')).json.data.items.length, 0)
  const listEnd = await f.call('GET', '/session-manager/api/list')
  assert.deepEqual(listEnd.json.data[0].sessions, [])
})

test('host entry exposes no automatic cleanup policy or settings route', async (t) => {
  const home = join(mkdtempSync(join(tmpdir(), 'dshsm-home-')), 'home')
  mkdirSync(home, { recursive: true })
  t.after(() => { try { rmSync(join(home, '..'), { recursive: true, force: true }) } catch { /* ignore */ } })
  const mod = await loadHost(t, home)
  const f = createFakeContext()
  mod.apply(f.ctx)
  t.after(() => { f.dispose(); delete process.env.DSH_TEST_HOME })

  await assert.rejects(f.call('POST', '/session-manager/api/trash/settings', { retentionDays: 30 }), /route .* should be registered/)
  assert.equal(existsSync(join(home, 'session-manager', 'settings.json')), false)
  const trash = await f.call('GET', '/session-manager/api/trash')
  assert.equal(trash.json.data.retentionDays, undefined)
  assert.equal('expiresAt' in trash.json.data, false)

  const missing = await f.call('POST', '/session-manager/api/delete', {})
  assert.equal(missing.status, 400)
  const wrongMethod = await f.call('POST', '/session-manager/api/trash')
  assert.equal(wrongMethod.status, 405)
})
