import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../src/client/index.js', import.meta.url), 'utf8')
const bundle = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

class FakeElement {
  constructor(tag) {
    this.tagName = tag.toUpperCase()
    this.attrs = {}
    this.children = []
    this.parentNode = null
    this.listeners = {}
    this.innerHTML = ''
    this.title = ''
  }

  getAttribute(name) { return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null }
  setAttribute(name, value) { this.attrs[name] = String(value) }
  hasAttribute(name) { return Object.hasOwn(this.attrs, name) }
  appendChild(child) { return this.insertBefore(child, null) }
  get nextSibling() {
    if (this.parentNode === null) return null
    const index = this.parentNode.children.indexOf(this)
    return index === -1 ? null : (this.parentNode.children[index + 1] ?? null)
  }

  insertBefore(child, reference) {
    if (child.parentNode) child.parentNode.removeChild(child)
    const index = reference === null ? this.children.length : this.children.indexOf(reference)
    this.children.splice(index, 0, child)
    child.parentNode = this
    return child
  }

  removeChild(child) {
    const index = this.children.indexOf(child)
    if (index !== -1) this.children.splice(index, 1)
    child.parentNode = null
    return child
  }

  addEventListener(type, listener) { this.listeners[type] = listener }

  descendants() {
    return this.children.flatMap(child => [child, ...child.descendants()])
  }

  matches(selector) {
    if (selector === 'button') return this.tagName === 'BUTTON'
    const attr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector)
    if (attr === null) throw new Error(`unsupported test selector: ${selector}`)
    return attr[2] === undefined ? this.hasAttribute(attr[1]) : this.getAttribute(attr[1]) === attr[2]
  }

  querySelectorAll(selector) { return this.descendants().filter(node => node.matches(selector)) }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null }
}

function createRuntime(options = {}) {
  const dispatched = []
  const listeners = new Map()
  const window = {
    dispatchEvent(event) {
      dispatched.push(event)
      for (const listener of listeners.get(event.type) ?? []) listener(event)
      return true
    },
    addEventListener(type, listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener])
    },
    removeEventListener(type, listener) {
      listeners.set(type, (listeners.get(type) ?? []).filter(item => item !== listener))
    },
  }
  const document = {
    getElementById() { return options.existingStyle ?? null },
    createElement(tag) { return new FakeElement(tag) },
    querySelectorAll() { return [] },
    head: { appendChild() {} },
  }
  const primitives = {
    Modal: 'Modal',
    Button: 'Button',
  }
  const React = {
    createElement(type, props, ...children) { return { type, props: props || {}, children } },
  }
  class CustomEvent {
    constructor(type, init) { this.type = type; this.detail = init?.detail }
  }
  const sandbox = {
    window,
    document,
    React,
    primitives,
    CustomEvent,
    module: { exports: {} },
    exports: {},
    setTimeout,
    clearTimeout,
    console,
    require(name) {
      if (name === 'react') return React
      if (name === '@deepseek-ai/dsh-client-ui-primitives') return primitives
      throw new Error(`unexpected module: ${name}`)
    },
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  new vm.Script(source, { filename: '@ratrme/dsh-session-manager/client' }).runInContext(sandbox)
  return { sandbox, window, document, dispatched }
}

test('client styles refresh in the existing style element after hot reload', () => {
  const existingStyle = { id: 'dsh-session-manager-styles', textContent: 'old rules' }
  const { sandbox } = createRuntime({ existingStyle })
  assert.equal(existingStyle.textContent, sandbox.STYLE_TEXT)
  assert.match(existingStyle.textContent, /\.dshsm-rowDelete\{/)
  assert.match(existingStyle.textContent, /\.dshsm-danger\.dshsm-danger\{/)
  assert.match(existingStyle.textContent, /\.dshsm-trashPanel\{/)
  assert.match(existingStyle.textContent, /\.dshsm-checkList\{/)
})

function flatten(node, out = []) {
  if (Array.isArray(node)) {
    for (const child of node) flatten(child, out)
  } else if (node && typeof node === 'object') {
    out.push(node)
    flatten(node.children, out)
    // React nodes handed through props (the Modal footer) render as children.
    if (node.props?.footer) flatten(node.props.footer, out)
  }
  return out
}

function registered(ctx, sandbox) {
  const entries = []
  const effects = []
  sandbox.apply({
    slots: {
      inject(name, callback) {
        const result = callback()
        return typeof result === 'function' ? result : () => {}
      },
      register(options, component) {
        entries.push({ options, component })
        return () => {}
      },
    },
    effect(callback, label) {
      const dispose = callback()
      effects.push({ label, dispose })
    },
    ...ctx,
  })
  return { entries, effects }
}

test('registers the settings page, workspace header entry, archived-row action, and overlay confirmation', () => {
  const { sandbox } = createRuntime()
  const { entries, effects } = registered({}, sandbox)
  assert.deepEqual(
    entries.map(({ options }) => [options.name, options.id ?? options.key, options.order ?? null]),
    [
      ['settings.section', 'session-manager', 16],
      ['settings.section.icon', 'session-manager', null],
      ['sidebar.workspaces.header.action', 'session-manager.open', 100],
      ['sidebar.workspaces.session.row.action', 'session-manager.delete-archived', 150],
      ['shell.overlay', 'session-manager.delete-confirm', 60],
    ],
  )
  for (const entry of entries) assert.equal(typeof entry.component, 'function')
  assert.deepEqual(effects.map(({ label }) => label), ['dsh-session-manager: archived search delete action'])
  assert.equal(typeof effects[0].dispose, 'function')
  assert.equal(sandbox.inject.includes('uiWorkspace'), true)
  assert.equal(sandbox.inject.includes('layout'), false)
})

test('workspace row action renders only for archived Sessions and requests the exact Session', () => {
  const { sandbox, dispatched } = createRuntime()
  const { entries } = registered({}, sandbox)
  const Button = entries.find(({ options }) => options.name === 'sidebar.workspaces.session.row.action').component
  const props = {
    sessionId: 'session-archived',
    displayTitle: '已归档的会话',
    useWorkspaces(select) { return select({ archivedSessionIds: ['session-active'] }) },
  }
  assert.equal(Button(props), null)

  props.useWorkspaces = select => select({ archivedSessionIds: ['session-archived'] })
  const button = Button(props)
  assert.equal(button.type, 'button')
  assert.equal(button.props.className, 'dshsm-rowDelete')
  assert.equal(button.props['aria-label'], '删除会话')
  assert.equal(button.props.title, '删除（移入回收站）')
  assert.equal(flatten(button.children).some(node => node.type === sandbox.TrashIcon), true)
  assert.equal(flatten(sandbox.TrashIcon()).some(node => node.type === 'svg'), true)

  button.props.onClick()
  assert.equal(dispatched.length, 1)
  assert.equal(dispatched[0].type, 'dsh-session-manager:delete-request')
  assert.equal(dispatched[0].detail.sessionId, 'session-archived')
  assert.equal(dispatched[0].detail.title, '已归档的会话')
})

test('search result appends Delete after Unarchive, is idempotent, and uses the row-backed Session id', () => {
  const { sandbox, document, dispatched } = createRuntime()
  const row = new FakeElement('div')
  row.setAttribute('role', 'treeitem')
  row.setAttribute('aria-description', '已归档')
  const unarchive = new FakeElement('button')
  unarchive.setAttribute('aria-label', '取消归档')
  row.appendChild(unarchive)
  row.__reactFiber$test = {
    memoizedProps: { result: { id: 'session-from-search', title: '搜索到的归档会话', archived: true } },
    return: null,
  }
  const activeRow = new FakeElement('div')
  activeRow.setAttribute('role', 'treeitem')
  const activeButton = new FakeElement('button')
  activeRow.appendChild(activeButton)
  activeRow.__reactInternalInstance$test = {
    memoizedProps: { result: { id: 'session-active', title: '未归档', archived: false } },
    return: null,
  }
  document.querySelectorAll = selector => selector === '[role="treeitem"]' ? [row, activeRow] : []

  sandbox.decorateArchivedSearchRows()
  sandbox.decorateArchivedSearchRows()

  assert.equal(row.children.length, 2)
  assert.equal(row.children[0], unarchive)
  const button = row.children[1]
  assert.equal(button.getAttribute('data-dsh-session-manager'), 'search-delete')
  assert.equal(button.getAttribute('aria-label'), '删除会话')
  assert.equal(button.title, '删除（移入回收站）')
  assert.match(button.innerHTML, /^<svg /)
  assert.equal(activeRow.children.length, 1)

  let prevented = false
  let stopped = false
  button.listeners.click({
    preventDefault() { prevented = true },
    stopPropagation() { stopped = true },
  })
  assert.equal(prevented, true)
  assert.equal(stopped, true)
  assert.equal(dispatched.length, 1)
  assert.equal(dispatched[0].type, 'dsh-session-manager:delete-request')
  assert.equal(dispatched[0].detail.sessionId, 'session-from-search')
  assert.equal(dispatched[0].detail.title, '搜索到的归档会话')
})

test('search result is left untouched when its exact Session id cannot be read', () => {
  const { sandbox, document } = createRuntime()
  const row = new FakeElement('div')
  row.setAttribute('role', 'treeitem')
  row.setAttribute('aria-description', '已归档')
  row.appendChild(new FakeElement('button'))
  document.querySelectorAll = selector => selector === '[role="treeitem"]' ? [row] : []

  sandbox.decorateArchivedSearchRows()

  assert.equal(row.children.length, 1)
})

test('search result removes our delete button when the same row is no longer archived', () => {
  const { sandbox, document } = createRuntime()
  const row = new FakeElement('div')
  row.setAttribute('role', 'treeitem')
  row.setAttribute('aria-description', '已归档')
  const unarchive = new FakeElement('button')
  unarchive.setAttribute('aria-label', '取消归档')
  row.appendChild(unarchive)
  row.__reactFiber$test = {
    memoizedProps: { result: { id: 'session-reused', title: '已取消归档', archived: true } },
    return: null,
  }
  document.querySelectorAll = selector => selector === '[role="treeitem"]' ? [row] : []
  sandbox.decorateArchivedSearchRows()
  assert.equal(row.children.length, 2)

  // The Host reuses this row node and flips archived to false.
  row.__reactFiber$test.memoizedProps.result.archived = false
  row.removeChild(unarchive)
  sandbox.decorateArchivedSearchRows()
  assert.equal(row.querySelector('[data-dsh-session-manager="search-delete"]'), null)
  assert.equal(row.children.length, 0)
})

test('settings rows show Delete only for archived sessions', () => {
  const { sandbox } = createRuntime()
  let state = {
    groups: [{
      workspaceId: 'workspace-1',
      title: 'deeepseek',
      path: 'D:\\code\\deeepseek',
      sessions: [
        { id: 'session-active', title: '未归档会话', archived: false },
        { id: 'session-archived', title: '已归档会话', archived: true },
      ],
    }],
    loading: false,
    error: null,
    tab: 'active',
    confirm: undefined,
    busy: false,
  }
  sandbox.React.useState = () => [state, value => {
    state = typeof value === 'function' ? value(state) : value
  }]
  sandbox.React.useEffect = () => {}
  const labelsOf = node => node.children.flat(Infinity).join('')
  const buttonLabels = tree => flatten(tree)
    .filter(node => node.type === 'Button')
    .map(labelsOf)
  const rowLabels = tree => flatten(tree)
    .filter(node => node.type === 'div' && node.props?.className === 'dshsm-rowActions')
    .map(node => flatten(node).filter(child => child.type === 'Button').map(labelsOf))

  const activeTree = sandbox.SessionManagerSection()
  assert.deepEqual(rowLabels(activeTree), [['归档']])
  assert.deepEqual(buttonLabels(activeTree), ['归档'])

  state = { ...state, tab: 'archived' }
  const archivedTree = sandbox.SessionManagerSection()
  assert.deepEqual(rowLabels(archivedTree), [['取消归档', '删除']])
  assert.deepEqual(buttonLabels(archivedTree), ['取消归档', '删除'])
})

function archiveFixture(sandbox, options = {}) {
  let state = {
    groups: [{
      workspaceId: 'workspace-1', title: 'deepeek', path: 'D:\\code\\deepeek',
      sessions: options.sessions || [
        { id: 'session-current', title: '当前会话', archived: false },
        { id: 'session-next', title: '另一个会话', archived: false },
      ],
    }],
    loading: false, error: null, notice: null, tab: 'active', confirm: undefined, busy: false, query: '', trashCount: 0,
  }
  sandbox.React.useState = () => [state, value => {
    state = typeof value === 'function' ? value(state) : value
  }]
  sandbox.React.useEffect = () => {}
  const opened = []
  const selected = []
  const requests = []
  const sessions = {
    list: {
      getSnapshot() {
        return {
          byId: {
            'session-current': { id: 'session-current', blank: false, retainedBy: { mainView: 1 } },
            'session-next': { id: 'session-next', blank: false, retainedBy: {} },
          },
        }
      },
      subscribe() { return () => {} },
    },
  }
  sandbox.fetch = async (url, fetchOptions) => {
    requests.push({ url, options: fetchOptions })
    if (url === '/session-manager/api/list') return { ok: true, json: async () => ({ ok: true, data: state.groups }) }
    if (url === '/session-manager/api/trash') return { ok: true, json: async () => ({ ok: true, data: { items: [], retentionDays: 7 } }) }
    if (url === '/session-manager/api/archive') return { ok: true, json: async () => ({ ok: true }) }
    throw new Error('unexpected ' + url)
  }
  registered({
    sessions,
    uiWorkspace: { openSession(id) { opened.push(id) } },
    layout: { selectPanel(id) { selected.push(id) } },
  }, sandbox)
  return { opened, selected, requests, getState: () => state }
}

test('archiving the Session currently shown hands the main view to another Session first (settings mode)', async () => {
  const { sandbox } = createRuntime()
  const fixture = archiveFixture(sandbox)
  const tree = sandbox.SessionManagerSection()
  const archive = flatten(tree).find(node => node.type === 'Button' && node.children.flat(Infinity).join('') === '归档')
  assert.ok(archive)
  await archive.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(fixture.opened, ['session-next'], 'open another Session before archiving the displayed one')
  assert.deepEqual(fixture.selected, [], 'settings mode keeps the underlying layout alone')
  assert.equal(fixture.requests.some(r => r.url === '/session-manager/api/archive'
    && JSON.parse(r.options.body).sessionId === 'session-current'), true)
})

test('archiving a background Session posts directly, and the only active Session is never archived blindly', async () => {
  const { sandbox } = createRuntime()
  const fixture = archiveFixture(sandbox, {
    sessions: [{ id: 'session-next', title: '后台会话', archived: false }],
  })
  let tree = sandbox.SessionManagerSection()
  let archive = flatten(tree).find(node => node.type === 'Button' && node.children.flat(Infinity).join('') === '归档')
  await archive.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(fixture.opened, [], 'a non-current Session needs no main-view switch')
  assert.equal(fixture.requests.some(r => r.url === '/session-manager/api/archive'), true)

  // With only the displayed Session left there is no safe hand-off target.
  const { sandbox: sandbox2 } = createRuntime()
  const solo = archiveFixture(sandbox2, {
    sessions: [{ id: 'session-current', title: '唯一会话', archived: false }],
  })
  tree = sandbox2.SessionManagerSection()
  archive = flatten(tree).find(node => node.type === 'Button' && node.children.flat(Infinity).join('') === '归档')
  await archive.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(solo.opened, [])
  assert.equal(solo.requests.some(r => r.url === '/session-manager/api/archive'), false)
  assert.match(String(solo.getState().notice), /唯一未归档|切换到其他会话/)
})

test('overlay confirmation posts the exact Session to delete and closes on success', async () => {
  const { sandbox, window } = createRuntime()
  const hooks = []
  const pendingEffects = []
  let hookIndex = 0
  sandbox.React.useState = initial => {
    const index = hookIndex++
    if (!(index in hooks)) hooks[index] = initial
    return [hooks[index], value => {
      hooks[index] = typeof value === 'function' ? value(hooks[index]) : value
    }]
  }
  sandbox.React.useEffect = effect => { pendingEffects.push(effect) }
  const render = () => { hookIndex = 0; return sandbox.SessionDeleteConfirmHost() }

  assert.equal(render(), null)
  const cleanup = pendingEffects.shift()()
  window.dispatchEvent(new sandbox.CustomEvent('dsh-session-manager:delete-request', {
    detail: { sessionId: 'session-target', title: '待删除会话' },
  }))
  const tree = render()
  assert.equal(tree.type, 'Modal')
  assert.equal(tree.props.title, '移入回收站')
  assert.equal(tree.props.description, '确定将会话“待删除会话”移入回收站吗？之后可在“回收站”中还原或永久删除。')

  const buttons = flatten(tree).filter(node => node.type === 'Button')
  assert.deepEqual(buttons.map(node => node.children.flat(Infinity).join('')), ['取消', '移入回收站'])

  let request = null
  sandbox.fetch = async (url, options) => {
    request = { url, options }
    return { ok: true, json: async () => ({ ok: true, data: [] }) }
  }
  await buttons[1].props.onClick()

  assert.equal(request.url, '/session-manager/api/delete')
  assert.equal(request.options.method, 'POST')
  assert.equal(request.options.headers['content-type'], 'application/json')
  assert.equal(JSON.parse(request.options.body).sessionId, 'session-target')
  assert.equal(render(), null)
  cleanup()
})

test('overlay confirmation keeps the dialog open and shows an API error', async () => {
  const { sandbox, window } = createRuntime()
  const hooks = []
  let hookIndex = 0
  sandbox.React.useState = initial => {
    const index = hookIndex++
    if (!(index in hooks)) hooks[index] = initial
    return [hooks[index], value => {
      hooks[index] = typeof value === 'function' ? value(hooks[index]) : value
    }]
  }
  const effects = []
  sandbox.React.useEffect = effect => { effects.push(effect) }
  const render = () => { hookIndex = 0; return sandbox.SessionDeleteConfirmHost() }
  assert.equal(render(), null)
  effects[0]()
  window.dispatchEvent(new sandbox.CustomEvent('dsh-session-manager:delete-request', {
    detail: { sessionId: 'session-error', title: '失败的会话' },
  }))
  sandbox.fetch = async () => ({ ok: true, json: async () => ({ ok: false, error: '拒绝删除' }) })

  const tree = render()
  const confirm = flatten(tree).find(node => node.type === 'Button'
    && node.children.flat(Infinity).join('') === '移入回收站')
  await confirm.props.onClick()
  const after = render()
  assert.notEqual(after, null)
  assert.equal(flatten(after).some(node => node.type === 'p'
    && node.children.flat(Infinity).join('') === '拒绝删除'), true)
  assert.equal(flatten(after).some(node => node.type === 'Button'
    && node.children.flat(Infinity).join('') === '移入回收站'), true)
})

function installHooks(sandbox) {
  const hooks = []
  const effects = []
  let index = 0
  sandbox.React.useState = initial => {
    const at = index++
    if (!(at in hooks)) hooks[at] = typeof initial === 'function' ? initial() : initial
    return [hooks[at], value => { hooks[at] = typeof value === 'function' ? value(hooks[at]) : value }]
  }
  sandbox.React.useEffect = (effect, deps) => { effects.push({ effect, deps }) }
  return {
    render(fn) { index = 0; return fn() },
    effects,
    hooks,
  }
}

test('workspace header button opens Settings directly on the session management section', () => {
  const { sandbox } = createRuntime()
  const targets = []
  const { entries } = registered({
    get(name) {
      return name === 'settingsNavigation' ? { open(target) { targets.push(target) } } : undefined
    },
  }, sandbox)
  assert.equal(entries.some(({ options }) => options.name === 'sidebar.panellist'), false)
  assert.equal(entries.some(({ options }) => options.name === 'main'), false)
  const entry = entries.find(({ options }) => options.name === 'sidebar.workspaces.header.action')
  assert.ok(entry)
  assert.equal(entry.options.id, 'session-manager.open')
  assert.equal(entry.options.order, 100)
  assert.equal(entry.options.label(), '会话管理')
  const button = entry.component()
  assert.equal(button.type, 'button')
  assert.equal(button.props.className, 'dshsm-headerAction')
  assert.equal(button.props['aria-label'], '会话管理')
  assert.equal(button.props.title, '会话管理')
  assert.ok(flatten(button).some(node => node.type === 'svg'))
  button.props.onClick()
  assert.equal(targets.length, 1)
  assert.equal(targets[0].section, 'session-manager')
  const settingsIcon = entries.find(({ options }) => options.name === 'settings.section.icon' && options.id === 'session-manager')
  assert.ok(settingsIcon)
  assert.ok(flatten(settingsIcon.component({ size: 16, active: true })).some(node => node.type === 'svg'))
})

test('recycle bin panel has no auto-cleanup controls and keeps restore/permanent-delete actions', () => {
  const { sandbox } = createRuntime()
  let state = {
    loading: false,
    items: [{
      id: 'session-trashed', sessionId: 'session-trashed', title: '已删除的会话',
      workspaceTitle: 'deeepseek', workspacePath: 'D:\\code\\deeepseek',
      deletedAt: '2026-12-29T01:02:03.000Z', sizeBytes: 2048, archived: true,
    }],
    error: null, actionError: null, busy: false, preview: null, previewError: null,
  }
  sandbox.React.useState = () => [state, value => { state = typeof value === 'function' ? value(state) : value }]
  sandbox.React.useEffect = () => {}
  const tree = sandbox.TrashPanel({ onChanged() {} })
  const all = flatten(tree)
  const labels = all.filter(node => node.type === 'Button').map(node => node.children.flat(Infinity).join(''))
  assert.ok(labels.includes('还原'))
  assert.ok(labels.includes('永久删除'))
  assert.ok(labels.includes('清空回收站'))
  assert.equal(all.some(node => String(node.props?.className || '').includes('dshsm-trashRow')), true)
  assert.equal(all.some(node => node.type === 'span' && node.children.flat(Infinity).join('') === '已删除的会话'), true)
  assert.equal(all.some(node => node.type === 'select'), false, 'the auto-cleanup policy selector is gone')
  assert.equal(all.some(node => node.type === 'option'), false)
  assert.equal(all.some(node => node.type === 'span' && node.children.flat(Infinity).join('').includes('不会自动清理')), true)
})

test('permanent-delete confirmation prechecks tracked files, leaves legacy candidates opt-in, and returns selections', async () => {
  const { sandbox } = createRuntime()
  const hooks = installHooks(sandbox)
  const preview = [{
    id: 'session-target', title: '样本会话',
    workspaceFiles: [
      { path: 'out/created.txt', size: 5, source: 'journal', selected: true, locked: false, note: '本会话新建，之后未被修改' },
      { path: 'legacy/old.md', size: 9, source: 'log', selected: false, locked: false, note: '由会话日志推断，请勾选确认' },
      { path: 'keep.txt', size: 7, source: 'journal', selected: false, locked: true, note: '之后被修改，已保留' },
    ],
  }]
  let selections = null
  const render = () => hooks.render(() => sandbox.PurgePreviewDialog({
    preview, busy: false, error: null,
    onCancel() {},
    onConfirm(value) { selections = value; return Promise.resolve() },
  }))
  let all = flatten(render())
  const modal = all.find(node => node.type === 'Modal')
  assert.equal(modal.props.title, '永久删除会话')
  assert.equal(modal.props.description, '确定永久删除会话“样本会话”吗？此操作不可恢复。')
  const summaryValue = all.find(node => node.type === 'span' && node.props.className === 'dshsm-purgeSummaryValue')
  assert.equal(summaryValue.children.flat(Infinity).join(''), '1 个文件')
  const pills = all.filter(node => node.type === 'span' && node.props.className === 'dshsm-statPill')
    .map(node => node.children.flat(Infinity).filter(child => typeof child === 'string').join(''))
  assert.deepEqual(pills, ['已确认新建 1', '待确认推断 1', '已保留 1'])
  let inputs = all.filter(node => node.type === 'input')
  assert.equal(inputs.length, 2, 'locked files use a lock glyph instead of a checkbox')
  assert.equal(inputs[0].props.checked, true)
  assert.equal(inputs[0].props.disabled, false)
  assert.equal(inputs[1].props.checked, false)
  assert.equal(inputs[1].props.disabled, false)
  const lockedRow = all.find(node => node.type === 'div' && node.props?.['data-locked'] === 'true')
  assert.ok(lockedRow)
  assert.equal(String(lockedRow.props.className).includes('dshsm-fileRowLocked'), true)
  assert.equal(flatten(lockedRow).some(node => node.type === 'input'), false)
  assert.equal(flatten(lockedRow).some(node => String(node.props?.className || '') === 'dshsm-fileLock'), true)
  let confirm = all.find(node => node.type === 'Button' && node.children.flat(Infinity).join('') === '永久删除')
  await confirm.props.onClick()
  assert.deepEqual(JSON.parse(JSON.stringify(selections)), [{ id: 'session-target', files: ['out/created.txt'] }])

  // Legacy log candidates need an explicit tick before they are submitted.
  inputs[1].props.onChange({ target: { checked: true } })
  all = flatten(render())
  confirm = all.find(node => node.type === 'Button' && node.children.flat(Infinity).join('') === '永久删除')
  await confirm.props.onClick()
  assert.deepEqual(JSON.parse(JSON.stringify(selections[0].files)).sort(), ['legacy/old.md', 'out/created.txt'])
})

test('permanent-delete confirmation can select every unlocked candidate, including time-window files', async () => {
  const { sandbox } = createRuntime()
  const hooks = installHooks(sandbox)
  const preview = [{
    id: 'session-target', title: '时间窗会话',
    workspaceFiles: [
      { path: 'out/created.txt', size: 5, source: 'journal', selected: true, locked: false, note: '本会话新建，之后未被修改' },
      { path: 'generated/shot.png', size: 10, source: 'scan', selected: false, locked: false, note: '会话执行工具期间新建（按时间窗推断），请核对后勾选' },
      { path: 'keep.txt', size: 7, source: 'journal', selected: false, locked: true, note: '之后被修改，已保留' },
    ],
  }]
  let selections = null
  const render = () => hooks.render(() => sandbox.PurgePreviewDialog({
    preview, busy: false, error: null, onCancel() {},
    onConfirm(value) { selections = value; return Promise.resolve() },
  }))
  let all = flatten(render())
  const bulk = label => all.find(node => node.type === 'Button' && node.children.flat(Infinity).join('') === label)
  assert.ok(bulk('全选可清理项'))
  assert.ok(bulk('取消全选'))

  await bulk('全选可清理项').props.onClick()
  all = flatten(render())
  let inputs = all.filter(node => node.type === 'input')
  assert.deepEqual(inputs.map(node => node.props.checked), [true, true])
  const lockedRow = all.find(node => node.type === 'div' && node.props?.['data-locked'] === 'true')
  assert.ok(lockedRow)
  assert.equal(flatten(lockedRow).some(node => node.type === 'input'), false, 'locked files stay unselectable')
  let confirm = all.find(node => node.type === 'Button' && node.children.flat(Infinity).join('') === '永久删除')
  await confirm.props.onClick()
  assert.deepEqual(JSON.parse(JSON.stringify(selections[0].files)).sort(), ['generated/shot.png', 'out/created.txt'])

  await bulk('取消全选').props.onClick()
  all = flatten(render())
  inputs = all.filter(node => node.type === 'input')
  assert.deepEqual(inputs.map(node => node.props.checked), [false, false])
  confirm = all.find(node => node.type === 'Button' && node.children.flat(Infinity).join('') === '永久删除')
  await confirm.props.onClick()
  assert.deepEqual(JSON.parse(JSON.stringify(selections[0].files)), [])
})

test('permanent-delete confirmation groups files by directory, collapses large groups, and selects whole groups', async () => {
  const { sandbox } = createRuntime()
  const hooks = installHooks(sandbox)
  const many = Array.from({ length: 10 }, (_, i) => ({
    path: 'shots/deep/img-' + i + '.png', size: 100, source: 'scan', selected: false, locked: false,
    note: '会话执行工具期间新建（按时间窗推断），请核对后勾选',
  }))
  const preview = [{
    id: 'session-target', title: '分组会话',
    workspaceFiles: [
      { path: 'index.html', size: 50, source: 'journal', selected: true, locked: false, note: '本会话新建，之后未被修改' },
      { path: 'shots/deep/img-locked.png', size: 1, source: 'scan', selected: false, locked: true, note: '会话结束后被修改，已保留' },
      ...many,
    ],
  }]
  let selections = null
  const render = () => hooks.render(() => sandbox.PurgePreviewDialog({
    preview, busy: false, error: null, onCancel() {},
    onConfirm(value) { selections = value; return Promise.resolve() },
  }))
  let all = flatten(render())
  const groupPath = all.find(node => node.type === 'span' && node.props.className === 'dshsm-fileGroupName')
  assert.equal(groupPath.children.flat(Infinity).join(''), 'shots/deep/')
  let inputs = all.filter(node => node.type === 'input')
  assert.equal(inputs.length, 2, 'large group starts collapsed: root file and group checkbox only')
  assert.equal(inputs[0].props.checked, true)
  assert.equal(inputs[1].props.checked, false)
  const chevron = () => all.find(node => node.type === 'button' && node.props?.className === 'dshsm-chevronBtn')
  assert.ok(chevron())
  assert.equal(chevron().props['aria-expanded'], false)

  // The group checkbox selects every unlocked file in the group, not the locked one.
  inputs[1].props.onChange({ target: { checked: true } })
  all = flatten(render())
  inputs = all.filter(node => node.type === 'input')
  assert.equal(inputs[1].props.checked, true)
  const meta = all.find(node => node.type === 'span' && node.props.className === 'dshsm-fileGroupMeta')
  assert.match(meta.children.flat(Infinity).join(''), /11 个文件.*已选 10/)
  let confirm = all.find(node => node.type === 'Button' && node.children.flat(Infinity).join('') === '永久删除')
  await confirm.props.onClick()
  assert.deepEqual(JSON.parse(JSON.stringify(selections[0].files)).sort(), ['index.html', ...many.map(file => file.path)].sort())

  // Expanding shows nested rows with relative names and keeps the locked row read-only.
  chevron().props.onClick()
  all = flatten(render())
  inputs = all.filter(node => node.type === 'input')
  assert.equal(inputs.length, 12, 'root file + group checkbox + 10 unlocked rows; the locked row has no input')
  const lockedRow = all.find(node => node.type === 'div' && node.props?.['data-locked'] === 'true')
  assert.ok(lockedRow)
  assert.equal(flatten(lockedRow).some(node => node.type === 'input'), false)
  assert.ok(all.filter(node => node.type === 'span' && node.props.className === 'dshsm-fileName')
    .map(node => node.children.flat(Infinity).join(''))
    .includes('img-0.png'))
  assert.equal(chevron().props['aria-expanded'], true)
  assert.match(chevron().props['aria-label'], /^收起 /)
})

test('permanent-delete confirmation summarizes file categories and filters the list', () => {
  const { sandbox } = createRuntime()
  const hooks = installHooks(sandbox)
  const preview = [{
    id: 'session-target', title: '筛选会话',
    workspaceFiles: [
      { path: 'shots/a-confirmed.txt', size: 10, source: 'journal', selected: true, locked: false, note: '本会话新建' },
      { path: 'shots/a-inferred.png', size: 20, source: 'scan', selected: false, locked: false, note: '按时间窗推断' },
      { path: 'shots/a-kept.txt', size: 30, source: 'journal', selected: false, locked: true, note: '之后被修改，已保留' },
      { path: 'root-inferred.txt', size: 40, source: 'scan', selected: false, locked: false, note: '按时间窗推断' },
    ],
  }]
  const render = () => hooks.render(() => sandbox.PurgePreviewDialog({
    preview, busy: false, error: null, onCancel() {}, onConfirm() { return Promise.resolve() },
  }))
  const fileNames = tree => flatten(tree)
    .filter(node => node.type === 'span' && node.props?.className === 'dshsm-fileName')
    .map(node => node.children.flat(Infinity).join(''))
  const chip = (tree, id) => flatten(tree)
    .find(node => node.type === 'button' && node.props?.className === 'dshsm-filterChip' && node.props['data-filter'] === id)

  let all = flatten(render())
  assert.equal(all.find(node => node.type === 'span' && node.props.className === 'dshsm-purgeSummaryValue').children.flat(Infinity).join(''), '1 个文件')
  assert.equal(all.find(node => node.type === 'span' && node.props.className === 'dshsm-purgeSummarySize').children.flat(Infinity).join(''), '10 B')
  const pills = all.filter(node => node.type === 'span' && node.props.className === 'dshsm-statPill')
    .map(node => node.children.flat(Infinity).filter(child => typeof child === 'string').join(''))
  assert.deepEqual(pills, ['已确认新建 1', '待确认推断 2', '已保留 1'])
  assert.deepEqual(all.filter(node => node.type === 'button' && node.props?.className === 'dshsm-filterChip')
    .map(node => node.props['data-filter']), ['all', 'confirmed', 'inferred', 'kept'])

  // 待确认：只显示可勾选的推断文件，不显示已确认和已保留的文件。
  chip(render(), 'inferred').props.onClick()
  let tree = render()
  assert.deepEqual(fileNames(tree).sort(), ['a-inferred.png', 'root-inferred.txt'])
  assert.equal(chip(tree, 'inferred').props['data-active'], 'true')

  // 已确认：只显示已确认的新建文件。
  chip(render(), 'confirmed').props.onClick()
  tree = render()
  assert.deepEqual(fileNames(tree), ['a-confirmed.txt'])

  // 已保留：只显示锁定文件，全部没有可勾选复选框。
  chip(render(), 'kept').props.onClick()
  tree = render()
  assert.deepEqual(fileNames(tree), ['a-kept.txt'])
  assert.equal(flatten(tree).filter(node => node.type === 'input').length, 0)
  assert.ok(flatten(tree).some(node => node.props?.className === 'dshsm-fileLock'))
})

test('clear-trash confirmation lists multiple sessions and submits every entry', async () => {
  const { sandbox } = createRuntime()
  const hooks = installHooks(sandbox)
  const preview = [
    { id: 'session-a', title: '会话 A', workspaceFiles: [{ path: 'a.txt', size: 1, source: 'journal', selected: true, locked: false }] },
    { id: 'session-b', title: '会话 B', workspaceFiles: [{ path: 'b.md', size: 2, source: 'log', selected: false, locked: false }] },
  ]
  let selections = null
  const render = () => hooks.render(() => sandbox.PurgePreviewDialog({
    preview, busy: false, error: null, onCancel() {},
    onConfirm(value) { selections = value; return Promise.resolve() },
  }))
  const all = flatten(render())
  const modal = all.find(node => node.type === 'Modal')
  assert.equal(modal.props.title, '清空回收站')
  assert.equal(modal.props.description, '确定永久清空回收站中的 2 个会话吗？此操作不可恢复。')
  const buttons = all.filter(node => node.type === 'Button').map(node => node.children.flat(Infinity).join(''))
  assert.equal(buttons.includes('清空回收站'), true)
  const confirm = all.find(node => node.type === 'Button' && node.children.flat(Infinity).join('') === '清空回收站')
  await confirm.props.onClick()
  assert.deepEqual(JSON.parse(JSON.stringify(selections)), [
    { id: 'session-a', files: ['a.txt'] },
    { id: 'session-b', files: [] },
  ])
})

test('settings page adds the recycle bin tab and mounts the shared trash panel there', () => {
  const { sandbox } = createRuntime()
  let state = {
    groups: [], loading: false, error: null, tab: 'trash', confirm: undefined, busy: false,
  }
  sandbox.React.useState = () => [state, value => { state = typeof value === 'function' ? value(state) : value }]
  sandbox.React.useEffect = () => {}
  const tree = sandbox.SessionManagerSection()
  const all = flatten(tree)
  const tabButtons = all.filter(node => node.type === 'button' && node.props?.role === 'tab')
  assert.deepEqual(tabButtons.map(node => node.props['data-tab']), ['active', 'archived', 'trash'])
  assert.deepEqual(tabButtons.map(node => flatten(node).find(child => String(child.props?.className || '').includes('dshsm-tabLabel')).children.flat(Infinity).join('')), ['未归档', '归档', '回收站'])
  assert.equal(all.some(node => String(node.props?.className || '') === 'dshsm-tabCount'), true)
  const panel = all.find(node => node.type === sandbox.TrashPanel)
  assert.ok(panel)
  assert.equal(typeof panel.props.onChanged, 'function')
})

test('client injects sessions, hides trashed catalog rows, and refreshes the sidebar on restore', async () => {
  const { sandbox } = createRuntime()
  let refreshes = 0
  const removed = []
  let catalogIds = ['session-already-trashed']
  const sessions = {
    refresh() { refreshes += 1; return Promise.resolve() },
    handleSessionRemoved(id) { removed.push(id); catalogIds = catalogIds.filter(item => item !== id) },
    list: {
      getSnapshot() { return { ids: catalogIds.slice() } },
      subscribe() { return () => {} },
    },
  }
  // On plugin load, rows already in the recycle bin are hidden from the sidebar
  // without re-listing the Host (which would resurrect a live trashed Session).
  sandbox.fetch = async (url) => {
    if (url === '/session-manager/api/trash') {
      return { ok: true, json: async () => ({ ok: true, data: { items: [{ id: 'session-already-trashed' }], retentionDays: 7 } }) }
    }
    throw new Error('unexpected ' + url)
  }
  const { entries } = registered({ sessions }, sandbox)
  assert.ok(entries.length > 0)
  assert.equal(sandbox.inject.includes('sessions'), true)
  assert.equal(sandbox.inject.includes('slots'), true)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(refreshes, 0, 'plugin load must not refresh a list that could include trashed live Sessions')
  assert.deepEqual(removed, ['session-already-trashed'])

  await sandbox.refreshSidebarSessions()
  assert.equal(refreshes, 1)
  assert.deepEqual(removed, ['session-already-trashed'])

  // A successful restore asks the sessions service to re-list the Host catalog.
  let state = {
    loading: false,
    items: [{ id: 'session-restore', title: '被还原的会话', workspaceTitle: 'deeepseek', workspacePath: 'D:\\code\\deeepseek' }],
    retentionDays: 7, error: null, actionError: null, busy: false, preview: null, previewError: null,
  }
  sandbox.React.useState = () => [state, value => { state = typeof value === 'function' ? value(state) : value }]
  sandbox.React.useEffect = () => { /* fetch on mount is not needed in this unit test */ }
  const calls = []
  removed.length = 0
  catalogIds = ['session-restore', 'session-other-trashed']
  sandbox.fetch = async (url, options) => {
    calls.push({ url, options })
    if (url === '/session-manager/api/trash/restore') return { ok: true, json: async () => ({ ok: true, data: [] }) }
    if (url === '/session-manager/api/trash') {
      return { ok: true, json: async () => ({ ok: true, data: { items: [{ id: 'session-other-trashed' }], retentionDays: 7 } }) }
    }
    throw new Error('unexpected ' + url)
  }
  let changed = 0
  const tree = sandbox.TrashPanel({ onChanged() { changed += 1 } })
  const restore = flatten(tree).find(node => node.type === 'Button' && node.children.flat(Infinity).join('') === '还原')
  assert.ok(restore)
  await restore.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(calls[0].url, '/session-manager/api/trash/restore')
  assert.equal(JSON.parse(calls[0].options.body).id, 'session-restore')
  assert.equal(refreshes, 2, 'restore refreshes the sidebar session catalog')
  assert.deepEqual(removed, ['session-other-trashed'], 'other trashed Sessions stay hidden after the refresh')
  assert.equal(changed, 1)
})

test('generated client bundle wraps the current source for this package', () => {
  assert.equal(manifest.name, '@ratrme/dsh-session-manager')
  assert.equal(manifest.engines?.dsh, '>=0.4.0-rc.2')
  assert.equal(bundle.startsWith(`window.__ModuleLoader__.load({ id: ${JSON.stringify(manifest.name)}, factory: (require) => {\n`), true)
  assert.equal(bundle.includes(source), true)
  assert.equal(bundle.endsWith('\nreturn module.exports; } });\n'), true)
})
