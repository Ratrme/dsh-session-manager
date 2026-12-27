window.__ModuleLoader__.load({ id: "@ratrme/dsh-session-manager", factory: (require) => {
var module = { exports: {} }; var exports = module.exports;
/**
 * dsh-session-manager — browser half source body.
 *
 * This file is the *body* of the client module system's lazy-CJS factory bundle
 * (`scripts/build-client.mjs` wraps it). The wrapper declares `module`,
 * `exports`, and injects `require`; this body must not redeclare either.
 * React and the DSH UI primitives are baseline externals the shell provides
 * through the shared platform module table (see packages/client/web/src/seed.ts).
 *
 * The page registers into the `settings.section` slot, so "会话管理" appears as
 * a top-level Settings page sibling of 插件(Plugins) — not a card inside it.
 * It reads/writes through the `/session-manager/api/*` JSON API served by the
 * host half; archive/unarchive/delete also keep the host's workspace domain in
 * sync (domain/changed), so the left sidebar updates live.
 */

var React = require('react')
var primitives = require('@deepseek-ai/dsh-client-ui-primitives')

var Modal = primitives.Modal
var Button = primitives.Button

function h(type, props) {
  var children = Array.prototype.slice.call(arguments, 2)
  return React.createElement(type, props || {}, children.length ? children : null)
}

function div(props) {
  var children = Array.prototype.slice.call(arguments, 1)
  return h('div', props, children)
}

function span(props) {
  var children = Array.prototype.slice.call(arguments, 1)
  return h('span', props, children)
}

function p(props) {
  var children = Array.prototype.slice.call(arguments, 1)
  return h('p', props, children)
}

function titleOf(session) {
  return session.title ? session.title : String(session.id)
}

/** Section chrome styled with the DSH `--dsw-alias-*` design tokens. */
var STYLE_ID = 'dsh-session-manager-styles'
var STYLE_TEXT = `
.dshsm-section{display:flex;flex-direction:column;gap:12px;max-width:760px;color:var(--dsw-alias-label-primary)}
.dshsm-heading{margin:0;font-size:18px;font-weight:600}
.dshsm-intro{margin:0;font-size:13px;color:var(--dsw-alias-label-tertiary)}
.dshsm-tabs{display:flex;align-items:flex-end;gap:22px;border-bottom:1px solid var(--dsw-alias-border-l2);margin-top:2px}
.dshsm-tab{position:relative;border:0;padding:7px 1px 9px;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:13px;line-height:20px;cursor:pointer}
.dshsm-tab[data-active='true'],.dshsm-tab:hover{color:var(--dsw-alias-label-primary)}
.dshsm-tab[data-active='true']::after{position:absolute;right:0;bottom:-1px;left:0;height:2px;border-radius:2px 2px 0 0;background:var(--dsw-alias-label-primary);content:''}
.dshsm-tab:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px;border-radius:2px;color:var(--dsw-alias-label-primary)}
.dshsm-cards{display:flex;flex-direction:column;gap:8px;margin-top:4px}
.dshsm-card{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;gap:10px}
.dshsm-cardHead{display:flex;align-items:center;gap:8px;min-width:0}
.dshsm-cardName{flex:none;font-size:14px;line-height:22px;font-weight:500;color:var(--dsw-alias-label-primary);white-space:nowrap}
.dshsm-cardPath{flex:1;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsm-cardCount{flex:none;margin-left:auto;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.dshsm-rows{display:flex;flex-direction:column}
.dshsm-row{display:flex;align-items:center;gap:8px;padding:6px 0;border-top:1px solid var(--dsw-alias-border-l1);font-size:13px}
.dshsm-rowTitle{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary)}
.dshsm-rowActions{flex:none;display:inline-flex;align-items:center;gap:4px}
.dshsm-empty{margin:0;padding:12px;border:1px dashed var(--dsw-alias-border-l3);border-radius:8px;text-align:center;font-size:13px;color:var(--dsw-alias-label-tertiary)}
.dshsm-loading{margin:0;font-size:13px;color:var(--dsw-alias-label-tertiary)}
.dshsm-error{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
.dshsm-danger.dshsm-danger{border-color:var(--dsw-alias-state-error-primary);box-shadow:inset 0 0 0 var(--dsh-hairline-width,.5px) var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.dshsm-danger.dshsm-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}
.dshsm-rowDelete{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;margin:-4px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.dshsm-rowDelete>svg{width:14px;height:14px}
.dshsm-rowDelete:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary)}
.dshsm-rowDelete:focus-visible{outline:2px solid var(--dsw-alias-state-error-primary);outline-offset:-2px}
.dshsm-rowDelete:disabled{opacity:.5;cursor:default}
.dshsm-dialog{width:min(480px,100%)}
`

/** Inject the section stylesheet once, before the page renders. */
function ensureStyles() {
  if (typeof document === 'undefined') return
  var el = document.getElementById(STYLE_ID)
  if (el === null) {
    el = document.createElement('style')
    el.id = STYLE_ID
    document.head.appendChild(el)
  }
  // HMR re-evaluates this module while the previous module's <style> stays
  // mounted. Refresh its text so changed rules reach existing pages too.
  if (el.textContent === STYLE_TEXT) return
  el.textContent = STYLE_TEXT
}
ensureStyles()

var DELETE_REQUEST_EVENT = 'dsh-session-manager:delete-request'
var SEARCH_DELETE_SELECTOR = '[data-dsh-session-manager="search-delete"]'
var TRASH_ICON_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v5M14 11v5"/></svg>'

function TrashIcon() {
  var line = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }
  return h('svg', Object.assign({ viewBox: '0 0 24 24', width: 14, height: 14, 'aria-hidden': true }, line),
    h('path', { d: 'M4 7h16' }),
    h('path', { d: 'M9 7V4h6v3' }),
    h('path', { d: 'M6 7l1 13h10l1-13' }),
    h('path', { d: 'M10 11v5M14 11v5' }),
  )
}

function requestSessionDelete(sessionId, displayTitle) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  window.dispatchEvent(new CustomEvent(DELETE_REQUEST_EVENT, {
    detail: {
      sessionId: String(sessionId),
      title: displayTitle ? String(displayTitle) : String(sessionId),
    },
  }))
}

/**
 * The frame-wide confirmation used by the sidebar delete buttons. The dialog
 * lives in `shell.overlay`, so it is not clipped by the sidebar scroller.
 */
function SessionDeleteConfirmHost() {
  var requestState = React.useState(null)
  var request = requestState[0]
  var setRequest = requestState[1]
  var busyState = React.useState(false)
  var busy = busyState[0]
  var setBusy = busyState[1]
  var errorState = React.useState(null)
  var error = errorState[0]
  var setError = errorState[1]

  React.useEffect(function () {
    function onRequest(event) {
      var detail = event && event.detail
      if (!detail || typeof detail.sessionId !== 'string') return
      setRequest({ id: detail.sessionId, title: detail.title || detail.sessionId })
      setBusy(false)
      setError(null)
    }
    window.addEventListener(DELETE_REQUEST_EVENT, onRequest)
    return function () { window.removeEventListener(DELETE_REQUEST_EVENT, onRequest) }
  }, [])

  if (request === null) return null

  function close() {
    if (busy) return
    setRequest(null)
    setError(null)
  }

  function confirm() {
    var current = request
    if (current === null) return
    setBusy(true)
    setError(null)
    return fetch('/session-manager/api/delete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: current.id }),
    })
      .then(function (res) {
        return res.json().catch(function () { return null }).then(function (json) {
          return { res: res, json: json }
        })
      })
      .then(function (result) {
        var json = result.json
        if (result.res.ok === false || !json || json.ok === false) {
          var error = new Error(json && json.error ? String(json.error) : '删除失败，请重试')
          error.userFacing = Boolean(json && json.error)
          throw error
        }
        setBusy(false)
        setRequest(null)
      })
      .catch(function (e) {
        if (!(e && e.userFacing)) console.warn('dsh-session-manager: delete failed', e)
        setBusy(false)
        setError(e && e.userFacing ? e.message : '删除失败，请重试')
      })
  }

  return h(Modal, {
    open: true,
    onClose: close,
    title: '删除会话',
    closeLabel: '关闭',
    description: '确定删除会话“' + request.title + '”吗？此操作不可恢复。',
    className: 'dshsm-dialog',
    footer: div({ style: { display: 'flex', gap: 8 } },
      h(Button, { variant: 'outline', disabled: busy, onClick: close }, '取消'),
      h(Button, { variant: 'outline', className: 'dshsm-danger', disabled: busy, onClick: confirm }, busy ? '删除中…' : '删除'),
    ),
  }, error === null ? null : p({ className: 'dshsm-error', role: 'alert' }, error))
}

/** Hover action shown only on archived workspace rows, after Unarchive. */
function ArchivedSessionDeleteButton(props) {
  var sessionId = props.sessionId
  var displayTitle = props.displayTitle || String(sessionId)
  var archived = props.useWorkspaces(function (snapshot) {
    return snapshot.archivedSessionIds.indexOf(sessionId) !== -1
  })
  if (!archived) return null
  return h('button', {
    type: 'button',
    className: 'dshsm-rowDelete',
    'aria-label': '删除会话',
    title: '删除',
    'data-dsh-session-manager': 'row-delete',
    onClick: function () { requestSessionDelete(sessionId, displayTitle) },
  }, h(TrashIcon))
}

/**
 * DSH's compact workspace search results expose no extension slot for row
 * actions, so the delete button is added directly after the built-in
 * Unarchive button. The React fiber supplies the exact Session id and title;
 * an ambiguous title is never used to guess which Session to delete.
 */
function readArchivedSearchResult(row) {
  if (!row || typeof row.getAttribute !== 'function' || row.getAttribute('role') !== 'treeitem') return null
  var keys = Object.getOwnPropertyNames(row)
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].indexOf('__reactFiber$') !== 0 && keys[i].indexOf('__reactInternalInstance$') !== 0) continue
    var fiber = row[keys[i]]
    while (fiber) {
      var props = fiber.memoizedProps
      if (props && props.result && typeof props.result.id === 'string') {
        return props.result.archived === true ? props.result : null
      }
      fiber = fiber.return
    }
  }
  return null
}

function addSearchDeleteButton(row, unarchiveButton) {
  var deleteButton = document.createElement('button')
  deleteButton.type = 'button'
  deleteButton.className = 'dshsm-rowDelete'
  deleteButton.setAttribute('data-dsh-session-manager', 'search-delete')
  deleteButton.setAttribute('aria-label', '删除会话')
  deleteButton.title = '删除'
  deleteButton.innerHTML = TRASH_ICON_SVG
  deleteButton.addEventListener('click', function (event) {
    event.preventDefault()
    event.stopPropagation()
    var current = readArchivedSearchResult(row)
    if (current !== null) requestSessionDelete(current.id, current.title || current.id)
  })
  unarchiveButton.parentNode.insertBefore(deleteButton, unarchiveButton.nextSibling)
}

function decorateArchivedSearchRows() {
  if (typeof document === 'undefined') return
  var rows = document.querySelectorAll('[role="treeitem"]')
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i]
    var result = readArchivedSearchResult(row)
    var injected = row.querySelector(SEARCH_DELETE_SELECTOR)
    if (result === null) {
      // React can keep the same row mounted when its archived flag flips.
      // Drop our button at once so it never lingers as a dead control.
      if (injected !== null && injected.parentNode) injected.parentNode.removeChild(injected)
      continue
    }
    if (injected !== null) continue
    var buttons = row.querySelectorAll('button')
    var unarchiveButton = null
    for (var j = 0; j < buttons.length; j++) {
      if (!buttons[j].hasAttribute('data-dsh-session-manager')) { unarchiveButton = buttons[j]; break }
    }
    if (unarchiveButton === null || !unarchiveButton.parentNode) continue
    addSearchDeleteButton(row, unarchiveButton)
  }
}

function installArchivedSearchDeleteActions() {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return function () {}
  var timer = null
  function schedule() {
    if (timer !== null) return
    timer = setTimeout(function () { timer = null; decorateArchivedSearchRows() }, 0)
  }
  var observer = new MutationObserver(schedule)
  observer.observe(document.documentElement, { childList: true, subtree: true })
  decorateArchivedSearchRows()
  return function () {
    observer.disconnect()
    if (timer !== null) clearTimeout(timer)
    var injected = document.querySelectorAll(SEARCH_DELETE_SELECTOR)
    for (var i = 0; i < injected.length; i++) {
      if (injected[i].parentNode) injected[i].parentNode.removeChild(injected[i])
    }
  }
}

function SessionManagerSection() {
  var state = React.useState({
    groups: [], loading: true, error: null,
    tab: 'active', confirm: undefined, busy: false,
  })
  var s = state[0]
  var set = state[1]

  function setTab(tab) {
    set(function (prev) { return Object.assign({}, prev, { tab: tab }) })
  }

  function refresh() {
    set(function (prev) { return Object.assign({}, prev, { loading: true, error: null }) })
    return fetch('/session-manager/api/list')
      .then(function (res) { return res.json() })
      .then(function (json) { set(function (prev) { return Object.assign({}, prev, { groups: json.data || [], loading: false }) }) })
      .catch(function (e) { set(function (prev) { return Object.assign({}, prev, { error: String(e), loading: false }) }) })
  }

  function commit(path, body) {
    set(function (prev) { return Object.assign({}, prev, { busy: true, error: null }) })
    return fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    })
      .then(function (res) { return res.json() })
      .then(function (json) {
        if (json && json.ok === false) throw new Error(json.error || '操作失败')
        return json
      })
      .then(function () {
        set(function (prev) { return Object.assign({}, prev, { busy: false, confirm: undefined }) })
        return refresh()
      })
      .catch(function (e) {
        set(function (prev) { return Object.assign({}, prev, { busy: false, confirm: undefined, error: String(e) }) })
      })
  }

  React.useEffect(function () { refresh() }, [])

  var archive = function (id) { return commit('/session-manager/api/archive', { sessionId: id, archived: true }) }
  var unarchive = function (id) { return commit('/session-manager/api/unarchive', { sessionId: id }) }

  function closeConfirm() {
    if (s.busy) return
    set(function (prev) { return Object.assign({}, prev, { confirm: undefined }) })
  }

  function requestDelete(session) {
    set(function (prev) {
      return Object.assign({}, prev, {
        confirm: {
          title: '删除会话',
          description: '确定删除会话“' + titleOf(session) + '”吗？此操作不可恢复。',
          confirmLabel: '删除',
          busyLabel: '删除中…',
          onConfirm: function () { return commit('/session-manager/api/delete', { sessionId: session.id }) },
        },
      })
    })
  }

  function renderRow(x, isArchived) {
    return div({ key: x.id, className: 'dshsm-row' },
      span({ className: 'dshsm-rowTitle', title: x.id }, titleOf(x)),
      div({ className: 'dshsm-rowActions' },
        isArchived
          ? h(Button, { variant: 'outline', size: 'sm', disabled: s.busy, onClick: function () { unarchive(x.id) } }, '取消归档')
          : h(Button, { variant: 'outline', size: 'sm', disabled: s.busy, onClick: function () { archive(x.id) } }, '归档'),
        isArchived
          ? h(Button, { variant: 'outline', size: 'sm', className: 'dshsm-danger', disabled: s.busy, onClick: function () { requestDelete(x) } }, '删除')
          : null,
      ),
    )
  }

  function renderCard(g, isArchived) {
    return div({ key: g.workspaceId, className: 'dshsm-card' },
      div({ className: 'dshsm-cardHead' },
        span({ className: 'dshsm-cardName', title: g.title }, g.title),
        span({ className: 'dshsm-cardPath', title: g.path }, g.path),
        span({ className: 'dshsm-cardCount' }, g.sessions.length + ' 个会话'),
      ),
      div({ className: 'dshsm-rows' }, g.sessions.map(function (x) { return renderRow(x, isArchived) })),
    )
  }

  function renderConfirm() {
    var c = s.confirm
    if (c === undefined) return null
    return h(Modal, {
      open: true,
      onClose: closeConfirm,
      title: c.title,
      closeLabel: '关闭',
      description: c.description,
      className: 'dshsm-dialog',
      footer: div({ style: { display: 'flex', gap: 8 } },
        h(Button, { variant: 'outline', disabled: s.busy, onClick: closeConfirm }, '取消'),
        h(Button, { variant: 'outline', className: 'dshsm-danger', disabled: s.busy, onClick: c.onConfirm }, s.busy ? c.busyLabel : c.confirmLabel),
      ),
    })
  }

  var isArchived = s.tab === 'archived'
  var expandedGroups = s.groups
    .map(function (g) {
      return {
        workspaceId: g.workspaceId,
        path: g.path,
        title: g.title,
        sessions: g.sessions.filter(function (x) { return isArchived ? x.archived : !x.archived }),
      }
    })
    .filter(function (g) { return g.sessions.length > 0 })

  return div({ className: 'dshsm-section' },
    h('h2', { className: 'dshsm-heading' }, '会话管理'),
    p({ className: 'dshsm-intro' }, '按工作区分组展示会话，支持归档、取消归档与删除。'),
    div({ className: 'dshsm-tabs', role: 'tablist' },
      h('button', {
        type: 'button', role: 'tab', className: 'dshsm-tab',
        'aria-selected': !isArchived, 'data-active': !isArchived ? 'true' : undefined,
        onClick: function () { setTab('active') },
      }, '未归档'),
      h('button', {
        type: 'button', role: 'tab', className: 'dshsm-tab',
        'aria-selected': isArchived, 'data-active': isArchived ? 'true' : undefined,
        onClick: function () { setTab('archived') },
      }, '归档'),
    ),
    s.error ? p({ className: 'dshsm-error' }, s.error) : null,
    s.loading
      ? p({ className: 'dshsm-loading' }, '加载中…')
      : (expandedGroups.length === 0
        ? p({ className: 'dshsm-empty' }, isArchived ? '暂无归档会话' : '暂无未归档会话')
        : div({ className: 'dshsm-cards' }, expandedGroups.map(function (g) { return renderCard(g, isArchived) }))),
    renderConfirm(),
  )
}

// The one top-level Settings nav row this plugin owns, sibling of 插件(Plugins).
var inject = ['slots']

function apply(ctx) {
  ctx.slots.inject('settings.section', () => ctx.slots.register(
    {
      name: 'settings.section',
      id: 'session-manager',
      order: 16,
      label: function () { return '会话管理' },
    },
    SessionManagerSection,
  ))

  // Order 150 sits directly after the host's unarchive button (100) and
  // before pin (200). The row component renders only for archived Sessions;
  // pin already hides itself on archived rows, so Delete follows Unarchive.
  ctx.slots.inject('sidebar.workspaces.session.row.action', () => ctx.slots.register(
    {
      name: 'sidebar.workspaces.session.row.action',
      id: 'session-manager.delete-archived',
      order: 150,
      label: function () { return '删除' },
    },
    ArchivedSessionDeleteButton,
  ))

  ctx.slots.inject('shell.overlay', () => ctx.slots.register(
    {
      name: 'shell.overlay',
      id: 'session-manager.delete-confirm',
      order: 60,
      label: function () { return '删除会话' },
    },
    SessionDeleteConfirmHost,
  ))

  ctx.effect(() => installArchivedSearchDeleteActions(), 'dsh-session-manager: archived search delete action')
}

module.exports = { apply: apply, inject: inject }

return module.exports; } });
