import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import {
  autoPurgeExpired, cleanupAttachmentsForTrashed, computeWorkspaceCandidates, DEFAULT_RETENTION_DAYS,
  finishRestore, listTrash, moveSessionToTrash, previewTrash, purgeTrashSelections, readSettings, readTrashMeta,
  restoreSessionFiles, rollbackRestoredFiles, writeSettings,
} from '../src/trash.js'
import { deriveJournalCandidates, inspectFile, mergeJournalTurn, readJournal, writeJournal } from '../src/journal.js'
import {
  attachmentIdsInText, collectLogWritePaths, collectToolActivityIntervals, parseLogLines, readLogText, scanZstdFrames,
} from '../src/session-log.js'
import { readDomain, readSessionRecord, workspaceDirName } from '../src/core.js'
import { createOutputTracker } from '../src/tracker.js'

const SESSION = 'session-11111111-2222-4333-8444-555555555555'
const OTHER = 'session-99999999-8888-4777-8666-555555555555'

function tempHome(t) {
  const root = mkdtempSync(join(tmpdir(), 'dshsm-test-'))
  t.after(() => { try { rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ } })
  const home = join(root, 'home')
  const workspace = join(root, 'workspace')
  mkdirSync(home, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  return { root, home, workspace }
}

function zstdLog(events) {
  const frames = events.map((event) => zstdCompressSync(Buffer.from(JSON.stringify(event) + '\n')))
  return Buffer.concat(frames)
}

function writeSessionLog(dir, events) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), zstdLog(events))
}

function writeProjectCache(home, sessionId, cwd, title) {
  const dir = join(home, 'storages', 'session_projcache', 'sessions')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${sessionId}.json`), JSON.stringify({
    version: 7,
    record: { identity: { cwd, createdAt: 1700000000000, formatVersion: 4 }, rows: { title: { val: title } } },
  }))
}

function writeWorkspaceV3(home, workspacePath) {
  mkdirSync(join(home, 'storages'), { recursive: true })
  writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 3 },
    global: { initialized: true, workspaceIds: ['ws-1'], archivedSessionIds: [], pinnedSessionIds: [] },
    tables: {
      workspaces: {
        'ws-1': { title: 'deeepseek', defaultEnvironmentId: 'env-1', sessionIds: [SESSION], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      },
      environments: {
        'env-1': { resources: [{ kind: 'dir', path: workspacePath }], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      },
    },
  }))
}

function seedSession(home, workspace, { title = '测试会话', events = [], sessionId = SESSION } = {}) {
  const projectDir = join(home, 'sessions', workspaceDirName(workspace))
  const sessionDir = join(projectDir, sessionId)
  writeSessionLog(sessionDir, events)
  writeFileSync(join(sessionDir, 'extra.bin'), 'session payload')
  writeProjectCache(home, sessionId, workspace, title)
  writeWorkspaceV3(home, workspace)
  return { projectDir, sessionDir, sessionId }
}

function writeFile(path, text) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  return path
}

function attachmentFile(home, hex, text = 'image-bytes') {
  return writeFile(join(home, 'attachments', 'v1', 'objects', hex.slice(0, 2), hex), text)
}

function journalFor(home, sessionId, workspace, files) {
  const journal = mergeJournalTurn(null, { sessionId, turn: 1, cwd: workspace, files })
  writeJournal(home, journal)
  return journal
}

function journalEntry(absPath, action) {
  const info = inspectFile(absPath)
  return { path: absPath, absPath, action, hash: info?.hash ?? null, size: info?.size ?? null, mtimeMs: info?.mtimeMs ?? null }
}

test('settings default to seven days and accept only 3, 7, 30 or permanent', (t) => {
  const { home } = tempHome(t)
  assert.equal(DEFAULT_RETENTION_DAYS, 7)
  assert.deepEqual(readSettings(home), { retentionDays: 7 })
  assert.throws(() => writeSettings(home, { retentionDays: 5 }))
  assert.equal(writeSettings(home, { retentionDays: 30 }).retentionDays, 30)
  assert.equal(writeSettings(home, { retentionDays: 0 }).retentionDays, 0)
  assert.deepEqual(readSettings(home), { retentionDays: 0 })
  assert.equal(writeSettings(home, { retentionDays: '3' }).retentionDays, 3)
})

test('soft delete moves the Session and projcache into trash; restore brings both back', (t) => {
  const { home, workspace } = tempHome(t)
  const seeded = seedSession(home, workspace, { title: '归档后要删除' })
  const logText = 'hello'
  writeFileSync(join(seeded.sessionDir, 'note.txt'), logText)
  const meta = moveSessionToTrash(home, {
    sessionId: SESSION, title: '归档后要删除', cwd: workspace, workspaceId: 'ws-1', workspaceTitle: 'deeepseek',
    workspacePath: workspace, archived: true, pinned: false,
  })
  assert.equal(existsSync(seeded.sessionDir), false)
  assert.equal(existsSync(join(home, 'storages', 'session_projcache', 'sessions', `${SESSION}.json`)), false)
  const trashDir = join(home, 'session-manager', 'trash', SESSION)
  assert.equal(existsSync(join(trashDir, 'session', 'note.txt')), true)
  assert.equal(existsSync(join(trashDir, 'projcache.json')), true)
  assert.equal(meta.archived, true)
  assert.equal(meta.hasSessionDir, true)
  assert.ok(meta.sizeBytes > 0)

  const listed = listTrash(home)
  assert.equal(listed.retentionDays, 7)
  assert.equal(listed.items.length, 1)
  assert.equal(listed.items[0].id, SESSION)
  assert.equal(listed.items[0].title, '归档后要删除')
  assert.equal(listed.items[0].archived, true)
  const expected = Date.parse(meta.deletedAt) + 7 * 24 * 3600 * 1000
  assert.equal(Date.parse(listed.items[0].expiresAt), expected)

  // A second soft delete of the same Session is refused.
  assert.throws(() => moveSessionToTrash(home, { sessionId: SESSION, cwd: workspace }), /已在回收站/)

  const restoredMeta = restoreSessionFiles(home, SESSION)
  assert.equal(restoredMeta.sessionId, SESSION)
  assert.equal(existsSync(join(seeded.sessionDir, 'note.txt')), true)
  assert.equal(existsSync(join(home, 'storages', 'session_projcache', 'sessions', `${SESSION}.json`)), true)
  finishRestore(home, SESSION)
  assert.equal(existsSync(trashDir), false)
  assert.equal(readSessionRecord(home, SESSION)?.title, '归档后要删除')
})

test('restore refuses to overwrite an existing Session and rollback keeps files in trash', (t) => {
  const { home, workspace } = tempHome(t)
  const seeded = seedSession(home, workspace)
  moveSessionToTrash(home, { sessionId: SESSION, title: 'x', cwd: workspace, workspacePath: workspace, archived: false })
  mkdirSync(seeded.sessionDir, { recursive: true })
  writeFileSync(join(seeded.sessionDir, 'occupied.txt'), 'keep')
  assert.throws(() => restoreSessionFiles(home, SESSION), /已存在/)
  assert.equal(existsSync(join(home, 'session-manager', 'trash', SESSION, 'session')), true)
  rmSync(seeded.sessionDir, { recursive: true, force: true })
  restoreSessionFiles(home, SESSION)
  // Simulate a failed re-attach: files return to the trash entry.
  assert.equal(rollbackRestoredFiles(home, SESSION), true)
  assert.equal(existsSync(join(home, 'session-manager', 'trash', SESSION, 'session')), true)
  assert.equal(existsSync(seeded.sessionDir), false)
})

test('preview marks created-and-unchanged files selected, later-modified files kept, and legacy log files unchecked', (t) => {
  const { home, workspace } = tempHome(t)
  const out = writeFile(join(workspace, 'out', 'only.txt'), 'new output')
  const keep = writeFile(join(workspace, 'market-submission', 'keep.txt'), 'created then edited')
  const pre = writeFile(join(workspace, 'preexisting.txt'), 'was here before')
  const candidate = join(workspace, 'legacy', 'made.md')
  // The legacy candidate only exists in the Session log (no journal entry).
  writeFile(candidate, 'from log')
  const seeded = seedSession(home, workspace, {
    title: '清单测试',
    events: [
      { type: 'tool/call', data: { name: 'apply_patch', arguments: JSON.stringify({ input: '*** Begin Patch\n*** Add File: legacy/made.md\n+x\n*** Update File: preexisting.txt\n*** End Patch' }) } },
      { type: 'tool/call', data: { name: 'read', arguments: JSON.stringify({ file_path: 'preexisting.txt' }) } },
      { type: 'tool/call', data: { name: 'write', arguments: JSON.stringify({ file_path: 'legacy/from-write.txt', content: 'x' }) } },
    ],
  })
  writeFile(join(workspace, 'legacy', 'from-write.txt'), 'from write')
  const oldHash = inspectFile(keep).hash
  journalFor(home, SESSION, workspace, [
    journalEntry(out, 'created'),
    { path: 'market-submission/keep.txt', absPath: keep, action: 'created', hash: oldHash, size: 20, mtimeMs: 1 },
    journalEntry(pre, 'modified'),
  ])
  // The user edits a file the Session had created.
  writeFile(keep, 'created then edited by the user')
  moveSessionToTrash(home, { sessionId: SESSION, title: '清单测试', cwd: workspace, workspaceId: 'ws-1', workspaceTitle: 'deeepseek', workspacePath: workspace, archived: false })

  const preview = previewTrash(home, [SESSION])
  assert.equal(preview.length, 1)
  const files = preview[0].workspaceFiles
  const byPath = new Map(files.map((f) => [f.path, f]))
  assert.deepEqual(files.map((f) => f.path).sort(), ['legacy/from-write.txt', 'legacy/made.md', 'market-submission/keep.txt', 'out/only.txt'])
  assert.equal(byPath.get('out/only.txt').source, 'journal')
  assert.equal(byPath.get('out/only.txt').selected, true)
  assert.equal(byPath.get('out/only.txt').locked, false)
  assert.equal(byPath.get('market-submission/keep.txt').selected, false)
  assert.equal(byPath.get('market-submission/keep.txt').locked, true)
  assert.match(byPath.get('market-submission/keep.txt').note, /已保留/)
  assert.equal(byPath.get('legacy/made.md').source, 'log')
  assert.equal(byPath.get('legacy/made.md').selected, false)
  assert.equal(byPath.get('legacy/from-write.txt').source, 'log')
  assert.equal(byPath.has('preexisting.txt'), false)
  for (const f of files) assert.equal('absPath' in f, false)
  assert.equal(existsSync(seeded.sessionDir), false)
})

test('purge deletes selected created files, prunes empty directories, keeps modified/preexisting files, and clears only exclusive attachments and image cache', (t) => {
  const { home, workspace } = tempHome(t)
  const only = writeFile(join(workspace, 'out', 'only.txt'), 'new output')
  const keep = writeFile(join(workspace, 'market-submission', 'keep.txt'), 'created then edited')
  const pre = writeFile(join(workspace, 'preexisting.txt'), 'was here before')
  const candidate = writeFile(join(workspace, 'legacy', 'made.md'), 'from log')
  const exclusiveHex = 'a'.repeat(64)
  const sharedHex = 'b'.repeat(64)
  const exclusive = attachmentFile(home, exclusiveHex, 'exclusive image')
  const shared = attachmentFile(home, sharedHex, 'shared image')
  writeFile(join(home, 'cache', 'attachments', 'request-images', 'ab', 'cached.bin'), 'cache')

  // Another Session keeps the shared attachment alive.
  const otherEvents = [{ type: 'tool/result', data: { message: { content: [{ type: 'image', attachment: { attachmentId: `sha256:${sharedHex}` } }] } } }]
  writeSessionLog(join(home, 'sessions', workspaceDirName(workspace), OTHER), otherEvents)

  const ownEvents = [
    { type: 'tool/result', data: { message: { content: [
      { type: 'image', attachment: { attachmentId: `sha256:${exclusiveHex}` } },
      { type: 'image', attachment: { attachmentId: `sha256:${sharedHex}` } },
    ] } } },
    { type: 'tool/call', data: { name: 'apply_patch', arguments: JSON.stringify({ input: '*** Begin Patch\n*** Add File: legacy/made.md\n+x\n*** End Patch' }) } },
  ]
  seedSession(home, workspace, { title: '永久删除测试', events: ownEvents })
  const oldHash = inspectFile(keep).hash
  journalFor(home, SESSION, workspace, [
    journalEntry(only, 'created'),
    { path: 'market-submission/keep.txt', absPath: keep, action: 'created', hash: oldHash, size: 20, mtimeMs: 1 },
    journalEntry(pre, 'modified'),
  ])
  writeFile(keep, 'created then edited by the user')
  moveSessionToTrash(home, { sessionId: SESSION, title: '永久删除测试', cwd: workspace, workspaceId: 'ws-1', workspaceTitle: 'deeepseek', workspacePath: workspace, archived: true })

  const [result] = purgeTrashSelections(home, [{
    id: SESSION,
    files: ['out/only.txt', 'legacy/made.md', 'market-submission/keep.txt', 'preexisting.txt', '../escape.txt'],
  }])
  assert.equal(result.ok, true)
  assert.deepEqual(result.deletedFiles.sort(), ['legacy/made.md', 'out/only.txt'])
  assert.equal(existsSync(only), false)
  assert.equal(existsSync(candidate), false)
  assert.equal(existsSync(join(workspace, 'out')), false, 'directory left empty by cleanup is removed')
  assert.equal(existsSync(join(workspace, 'legacy')), false)
  assert.equal(existsSync(keep), true)
  assert.equal(readFileSync(keep, 'utf8'), 'created then edited by the user')
  assert.equal(existsSync(pre), true)
  const skipped = new Map(result.skippedFiles.map((f) => [f.path, f.reason]))
  assert.match(skipped.get('market-submission/keep.txt'), /已保留/)
  assert.ok(skipped.has('preexisting.txt'))
  assert.ok(skipped.has('../escape.txt'))

  assert.equal(result.attachmentsSkipped, false)
  assert.equal(result.deletedAttachments, 1)
  assert.equal(result.keptSharedAttachments, 1)
  assert.equal(existsSync(exclusive), false)
  assert.equal(existsSync(shared), true)
  assert.equal(result.cacheCleared, true)
  assert.equal(existsSync(join(home, 'cache', 'attachments', 'request-images')), false)

  assert.equal(existsSync(join(home, 'session-manager', 'trash', SESSION)), false)
  assert.equal(existsSync(join(home, 'storages', 'session_projcache', 'sessions', `${SESSION}.json`)), false)
  assert.equal(readJournal(home, SESSION), null)
  assert.equal(listTrash(home).items.length, 0)
})

test('attachment cleanup is skipped whole when any other Session log cannot be read', (t) => {
  const { home, workspace } = tempHome(t)
  const hex = 'c'.repeat(64)
  const object = attachmentFile(home, hex)
  seedSession(home, workspace, {
    events: [{ type: 'tool/result', data: { message: { content: [{ type: 'image', attachment: { attachmentId: `sha256:${hex}` } }] } } }],
  })
  // Corrupt another Session's log so the shared-reference scan cannot finish.
  const brokenDir = join(home, 'sessions', workspaceDirName(workspace), OTHER)
  mkdirSync(brokenDir, { recursive: true })
  writeFileSync(join(brokenDir, 'session.v4.jsonl.zstd'), Buffer.from('not a zstandard frame'))
  moveSessionToTrash(home, { sessionId: SESSION, cwd: workspace, workspacePath: workspace })
  const result = cleanupAttachmentsForTrashed(home, SESSION)
  assert.equal(result.skipped, true)
  assert.equal(existsSync(object), true)
  assert.match(result.warnings.join('\n'), /跳过附件清理/)
})

test('auto purge removes entries past retention and never selects legacy log-inferred files', (t) => {
  const { home, workspace } = tempHome(t)
  const created = writeFile(join(workspace, 'output', 'fresh.txt'), 'created output')
  const legacy = writeFile(join(workspace, 'legacy', 'old.md'), 'legacy output')
  seedSession(home, workspace, {
    title: '自动清理',
    events: [{ type: 'tool/call', data: { name: 'apply_patch', arguments: JSON.stringify({ input: '*** Begin Patch\n*** Add File: legacy/old.md\n+x\n*** End Patch' }) } }],
  })
  journalFor(home, SESSION, workspace, [journalEntry(created, 'created')])
  moveSessionToTrash(home, { sessionId: SESSION, cwd: workspace, workspacePath: workspace, archived: false })
  assert.equal(autoPurgeExpired(home).filter((r) => r.ok).length, 0, 'a fresh entry is not expired')
  // Age the entry past the default seven days.
  const metaFile = join(home, 'session-manager', 'trash', SESSION, 'meta.json')
  const meta = JSON.parse(readFileSync(metaFile, 'utf8'))
  meta.deletedAt = new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString()
  writeFileSync(metaFile, JSON.stringify(meta))

  const results = autoPurgeExpired(home, Date.now() + 10 * 24 * 3600 * 1000)
  assert.equal(results.length, 1)
  assert.equal(results[0].ok, true)
  assert.equal(results[0].auto, true)
  assert.deepEqual(results[0].deletedFiles, ['output/fresh.txt'])
  assert.equal(existsSync(created), false)
  assert.equal(existsSync(legacy), true, 'legacy candidates are never auto-selected')
  assert.equal(listTrash(home).items.length, 0)

  // Permanent retention disables automatic cleanup entirely.
  writeSettings(home, { retentionDays: 0 })
  seedSession(home, workspace, { title: '永久保留' })
  moveSessionToTrash(home, { sessionId: SESSION, cwd: workspace, workspacePath: workspace })
  assert.deepEqual(autoPurgeExpired(home, Date.now() + 365 * 24 * 3600 * 1000), [])
  assert.equal(listTrash(home).items.length, 1)
})

test('zstd frame reader decodes every concatenated frame and tolerates a torn final frame', (t) => {
  const { root } = tempHome(t)
  const file = join(root, 'multi.jsonl.zstd')
  const first = zstdCompressSync(Buffer.from('{"type":"a","n":1}\n'))
  const second = zstdCompressSync(Buffer.from('{"type":"b","n":2}\n'))
  const torn = zstdCompressSync(Buffer.from('{"type":"c","n":3}\n')).subarray(0, 8)
  const buffer = Buffer.concat([first, second, torn])
  writeFileSync(file, buffer)
  const scan = scanZstdFrames(buffer)
  assert.equal(scan.frames.length, 2)
  assert.equal(typeof scan.tornStart, 'number')
  const events = parseLogLines(readLogText(file))
  assert.deepEqual(events.map((e) => e.type), ['a', 'b'])
})

test('legacy write-path extraction only uses Add/Move and known file-edit tools', () => {
  const events = [
    { type: 'tool/call', data: { name: 'apply_patch', arguments: JSON.stringify({ input: '*** Begin Patch\n*** Add File: out/a.txt\n+x\n*** Update File: src/preexisting.js\n*** Move to: out/moved.txt\n*** Delete File: old.txt\n*** End Patch' }) } },
    { type: 'tool/call', data: { name: 'write', arguments: JSON.stringify({ file_path: 'out/written.md', content: 'x' }) } },
    { type: 'tool/call', data: { name: 'str_replace_editor', arguments: JSON.stringify({ command: 'create', path: 'out/editor.txt', file_text: 'x' }) } },
    { type: 'tool/call', data: { name: 'read', arguments: JSON.stringify({ file_path: 'should/not/appear.txt' }) } },
    { type: 'tool/call', data: { name: 'todo_write', arguments: JSON.stringify({ todos: [{ content: 'x' }] }) } },
    { type: 'tool/call', data: { name: 'pwsh', arguments: JSON.stringify({ command: 'New-Item out/shell.txt' }) } },
  ]
  assert.deepEqual(collectLogWritePaths(events).map((x) => x.path), ['out/a.txt', 'out/moved.txt', 'out/written.md', 'out/editor.txt'])
})

test('tool activity intervals pair each call with its result and skip user questions', () => {
  const intervals = collectToolActivityIntervals([
    { type: 'tool/call', time: 1000, data: { callId: 'bash-1', name: 'ops_bash' } },
    { type: 'tool/call', time: 1100, data: { callId: 'ask-1', name: 'ask_user_question' } },
    { type: 'tool/result', time: 2000, data: { message: { toolCallId: 'ask-1' } } },
    { type: 'tool/result', time: 3000, data: { message: { toolCallId: 'bash-1' } } },
    { type: 'tool/call', time: 4000, data: { callId: 'write-1', name: 'write' } },
    { type: 'session/title', time: 9000 },
  ])
  assert.deepEqual(intervals, [
    { tool: 'ops_bash', start: 1000, end: 3000 },
    { tool: 'write', start: 4000, end: 9000 },
  ])
  assert.deepEqual(collectToolActivityIntervals([{ type: 'tool/call', data: { name: 'ops_bash' } }]), [])
})

test('preview attributes files created by shell tools inside tool-activity windows, unchecked', (t) => {
  const { home, workspace } = tempHome(t)
  const start = Date.now() - 1000
  seedSession(home, workspace, {
    title: '时间窗测试',
    events: [
      { type: 'tool/call', time: start, data: { callId: 'bash-1', name: 'ops_bash', arguments: JSON.stringify({ command: 'node shot.mjs' }) } },
      { type: 'tool/result', time: Date.now() + 30000, data: { message: { toolCallId: 'bash-1', content: [] } } },
    ],
  })
  const shot = writeFile(join(workspace, 'generated', 'shots', 'shot.png'), 'png-bytes')
  const cache = writeFile(join(workspace, 'generated', 'shots', 'cache.bin'), 'cache-bytes')
  moveSessionToTrash(home, { sessionId: SESSION, title: '时间窗测试', cwd: workspace, workspacePath: workspace })

  const [preview] = previewTrash(home, [SESSION])
  const byPath = new Map(preview.workspaceFiles.map((f) => [f.path, f]))
  for (const rel of ['generated/shots/shot.png', 'generated/shots/cache.bin']) {
    const file = byPath.get(rel)
    assert.ok(file, rel + ' should be offered')
    assert.equal(file.source, 'scan')
    assert.equal(file.selected, false)
    assert.equal(file.locked, false)
    assert.match(file.note, /时间窗/)
  }
  assert.equal(preview.workspaceFiles.every((f) => !('absPath' in f)), true)
  assert.ok(shot)
  assert.ok(cache)
})

test('files born outside every tool-activity window are not attributed to the Session', (t) => {
  const { home, workspace } = tempHome(t)
  const endedAt = Date.now() - 60000
  seedSession(home, workspace, {
    title: '窗外文件',
    events: [
      { type: 'tool/call', time: endedAt - 60000, data: { callId: 'bash-old', name: 'ops_bash' } },
      { type: 'tool/result', time: endedAt, data: { message: { toolCallId: 'bash-old', content: [] } } },
    ],
  })
  writeFile(join(workspace, 'later', 'unrelated.txt'), 'made later')
  moveSessionToTrash(home, { sessionId: SESSION, title: '窗外文件', cwd: workspace, workspacePath: workspace })
  assert.deepEqual(previewTrash(home, [SESSION])[0].workspaceFiles, [])
})

test('another Session journal claim keeps a scanned path out of this Session list', (t) => {
  const { home, workspace } = tempHome(t)
  seedSession(home, workspace, {
    title: '归属测试',
    events: [
      { type: 'tool/call', time: Date.now() - 1000, data: { callId: 'bash-1', name: 'ops_bash' } },
      { type: 'tool/result', time: Date.now() + 30000, data: { message: { toolCallId: 'bash-1', content: [] } } },
    ],
  })
  const shared = writeFile(join(workspace, 'other-owned', 'report.txt'), 'owned by other')
  journalFor(home, OTHER, workspace, [journalEntry(shared, 'created')])
  moveSessionToTrash(home, { sessionId: SESSION, title: '归属测试', cwd: workspace, workspacePath: workspace })
  assert.deepEqual(previewTrash(home, [SESSION])[0].workspaceFiles, [])
})

test('a time-window file changed after the Session stopped is shown locked', (t) => {
  const { home, workspace } = tempHome(t)
  seedSession(home, workspace, {
    title: '之后被修改',
    events: [
      { type: 'tool/call', time: Date.now() - 1000, data: { callId: 'bash-1', name: 'ops_bash' } },
      { type: 'tool/result', time: Date.now() + 5000, data: { message: { toolCallId: 'bash-1', content: [] } } },
    ],
  })
  const file = writeFile(join(workspace, 'generated', 'later-edited.txt'), 'first')
  if (!(lstatSync(file).birthtimeMs > 0)) { t.skip('filesystem does not report birth time'); return }
  // The birth time is inside the tool window, but the content was touched
  // after the Session's last tool activity.
  utimesSync(file, new Date(Date.now() + 20000), new Date(Date.now() + 20000))
  moveSessionToTrash(home, { sessionId: SESSION, title: '之后被修改', cwd: workspace, workspacePath: workspace })
  const entry = previewTrash(home, [SESSION])[0].workspaceFiles.find((f) => f.path === 'generated/later-edited.txt')
  assert.ok(entry, 'the file is still listed for reference')
  assert.equal(entry.locked, true)
  assert.match(entry.note, /会话结束后被修改/)
})

test('files written later by background processes inside a session-created directory are attributed', async (t) => {
  const { home, workspace } = tempHome(t)
  seedSession(home, workspace, {
    title: '后台目录写入',
    events: [
      { type: 'tool/call', time: Date.now() - 1000, data: { callId: 'bash-bg', name: 'ops_bash' } },
      { type: 'tool/result', time: Date.now() + 500, data: { message: { toolCallId: 'bash-bg', content: [] } } },
      { type: 'turn/end', time: Date.now() + 30000, data: { turn: 1, reason: { kind: 'completed' } } },
    ],
  })
  const dir = join(workspace, 'generated', 'profile')
  mkdirSync(dir, { recursive: true })
  if (!(lstatSync(dir).birthtimeMs > 0)) { t.skip('filesystem does not report birth time'); return }
  // The directory is born inside the tool window; the file arrives after the
  // window's tolerance (as a browser or script continuing in the background)
  // but while the Session is still active.
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 3200))
  writeFile(join(dir, 'late.cache'), 'written by a background process')
  moveSessionToTrash(home, { sessionId: SESSION, title: '后台目录写入', cwd: workspace, workspacePath: workspace })

  const entry = previewTrash(home, [SESSION])[0].workspaceFiles.find((f) => f.path === 'generated/profile/late.cache')
  assert.ok(entry, 'directory-owned output is listed')
  assert.equal(entry.source, 'scan')
  assert.equal(entry.selected, false)
  assert.equal(entry.locked, false)
  assert.match(entry.note, /新建目录|时间窗/)
})

test('purge deletes chosen time-window files, prunes their directories, and keeps unselected ones', (t) => {
  const { home, workspace } = tempHome(t)
  seedSession(home, workspace, {
    title: '时间窗清理',
    events: [
      { type: 'tool/call', time: Date.now() - 1000, data: { callId: 'bash-1', name: 'ops_bash' } },
      { type: 'tool/result', time: Date.now() + 30000, data: { message: { toolCallId: 'bash-1', content: [] } } },
    ],
  })
  const selected = writeFile(join(workspace, 'generated', 'deep', 'a.txt'), 'a')
  const kept = writeFile(join(workspace, 'generated', 'deep', 'b.txt'), 'b')
  moveSessionToTrash(home, { sessionId: SESSION, title: '时间窗清理', cwd: workspace, workspacePath: workspace })

  const [result] = purgeTrashSelections(home, [{ id: SESSION, files: ['generated/deep/a.txt'] }])
  assert.equal(result.ok, true)
  assert.deepEqual(result.deletedFiles, ['generated/deep/a.txt'])
  assert.equal(existsSync(selected), false)
  assert.equal(existsSync(kept), true)
  assert.equal(existsSync(join(workspace, 'generated', 'deep')), true, 'a directory still holding a file is kept')
  assert.equal(listTrash(home).items.length, 0)
})

test('auto purge never deletes time-window inferred files without confirmation', (t) => {
  const { home, workspace } = tempHome(t)
  seedSession(home, workspace, {
    title: '自动清理时间窗',
    events: [
      { type: 'tool/call', time: Date.now() - 1000, data: { callId: 'bash-1', name: 'ops_bash' } },
      { type: 'tool/result', time: Date.now() + 30000, data: { message: { toolCallId: 'bash-1', content: [] } } },
    ],
  })
  const scanned = writeFile(join(workspace, 'scan-auto', 'out.bin'), 'output')
  moveSessionToTrash(home, { sessionId: SESSION, cwd: workspace, workspacePath: workspace })
  const metaFile = join(home, 'session-manager', 'trash', SESSION, 'meta.json')
  const meta = JSON.parse(readFileSync(metaFile, 'utf8'))
  meta.deletedAt = new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString()
  writeFileSync(metaFile, JSON.stringify(meta))
  const results = autoPurgeExpired(home, Date.now() + 10 * 24 * 3600 * 1000)
  assert.equal(results.length, 1)
  assert.equal(results[0].ok, true)
  assert.deepEqual(results[0].deletedFiles, [])
  assert.equal(existsSync(scanned), true, 'inferred outputs require the user to tick them')
  assert.equal(listTrash(home).items.length, 0)
})

test('journal candidates require a recorded creation and unchanged content hash', (t) => {
  const { home, workspace } = tempHome(t)
  const created = writeFile(join(workspace, 'a.txt'), 'aaa')
  const modified = writeFile(join(workspace, 'b.txt'), 'bbb')
  const preexisting = writeFile(join(workspace, 'c.txt'), 'ccc')
  const outside = writeFile(join(workspace, '..', 'outside.txt'), 'outside')
  const journal = mergeJournalTurn(null, {
    sessionId: SESSION, turn: 1, cwd: workspace, files: [
      journalEntry(created, 'created'),
      journalEntry(modified, 'created'),
      journalEntry(preexisting, 'modified'),
    ],
  })
  writeJournal(home, journal)
  writeFile(modified, 'changed')
  const loaded = readJournal(home, SESSION)
  assert.ok(loaded)
  assert.equal(loaded.sessionId, SESSION)
  // A later turn that deletes the created file removes it from candidates.
  const { turn: _turn, ...rest } = journalEntry(created, 'deleted')
  const next = mergeJournalTurn(loaded, { sessionId: SESSION, turn: 2, cwd: workspace, files: [rest] })
  writeJournal(home, next)
  const candidates = deriveJournalCandidates(readJournal(home, SESSION), workspace)
  assert.equal(candidates.some((c) => c.path === 'a.txt'), false, 'deleted-by-session files are not offered')
  const b = candidates.find((c) => c.path === 'b.txt')
  assert.ok(b, 'the other created file is still listed')
  assert.equal(b.locked, true)
  assert.equal(b.selected, false)
  // Outside-root paths are never candidates, even if a journal names them.
  const rogue = mergeJournalTurn(null, { sessionId: SESSION, turn: 1, cwd: workspace, files: [journalEntry(outside, 'created')] })
  assert.deepEqual(deriveJournalCandidates(rogue, workspace).filter((c) => c.path.includes('outside')), [])
})

test('core exposes v3 environment paths and attachment ids are deduplicated', (t) => {
  const { home, workspace } = tempHome(t)
  writeWorkspaceV3(home, workspace)
  const state = readDomain(home)
  assert.equal(state.workspaces['ws-1'].path, workspace)
  const ids = attachmentIdsInText(`{"a":"sha256:${'d'.repeat(64)}"} "sha256:${'d'.repeat(64)}" sha256:${'e'.repeat(64)}`)
  assert.equal(ids.size, 2)
})

test('output tracker retries until the workspace-changes summary is stored and journals created files', async (t) => {
  const { home, workspace } = tempHome(t)
  const created = writeFile(join(workspace, 'out', 'new.txt'), 'brand new')
  const modified = writeFile(join(workspace, 'existing.txt'), 'changed by this turn')
  let summaryCalls = 0
  const summary = { turn: 3, cwd: workspace, files: [{ path: 'out/new.txt' }, { path: 'existing.txt' }], total: 2 }
  const service = {
    summary() { summaryCalls += 1; return summaryCalls < 2 ? undefined : summary },
    async diff(_id, _seq, index) {
      return index === 0
        ? { kind: 'text', before: false, after: true }
        : { kind: 'text', before: true, after: true }
    },
  }
  const ctx = {
    get(name) { return name === 'workspaceChanges' ? service : undefined },
    logger: { warn() {} },
  }
  const tracker = createOutputTracker(ctx, home)
  tracker.onSessionEvent({ id: SESSION }, { type: 'workspace/changes', seq: 9, data: { turn: 3 } })
  await tracker.idle()
  assert.ok(summaryCalls >= 2)
  const journal = readJournal(home, SESSION)
  assert.ok(journal)
  assert.equal(journal.workspaceRoot, workspace)
  const files = journal.turns['3'].files
  assert.equal(files.length, 2)
  const byPath = new Map(files.map((f) => [f.path, f]))
  assert.equal(byPath.get('out/new.txt').action, 'created')
  assert.equal(byPath.get('out/new.txt').hash, inspectFile(created).hash)
  assert.equal(byPath.get('existing.txt').action, 'modified')
  assert.equal(byPath.get('existing.txt').hash, inspectFile(modified).hash)
  const candidates = deriveJournalCandidates(journal, workspace)
  assert.deepEqual(candidates.map((c) => [c.path, c.selected]), [['out/new.txt', true]])
})
