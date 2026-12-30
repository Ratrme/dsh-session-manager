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
 * host half. Deleting moves a Session into the plugin recycle bin; permanent
 * deletion lives in the recycle bin and requires confirming a generated file
 * preview. The sidebar workspace header's trash icon is registered through
 * `sidebar.workspaces.header.action` and opens the same recycle bin in a modal.
 */

var React = require('react')
var primitives = require('@deepseek-ai/dsh-client-ui-primitives')

var Modal = primitives.Modal
var Button = primitives.Button

// The Client sessions service (injected as `sessions`) is the authoritative
// sidebar catalog. A restored Session exists on disk and in the workspace
// accounting, but the browser only learns about it again after a list refresh;
// deleting emits `api-session/removed`, restoring has no matching added event.
//
// Soft-deleted Sessions can stay live in the Host process (detaching their
// files does not dispose the live Session), so any later Host-list refresh
// would show a trashed Session again as an "Ungrouped" row. Keep the ids of
// trashed Sessions (from the plugin API) and permanently purged ids (browser
// local state) out of the client catalog, even when a stale Host summary
// arrives later. This calls the same ClientSessions method the controller uses
// for its own `api-session/removed` event; when unavailable it degrades safely.
var sessionsService = null
var trashedSidebarIds = Object.create(null)
var purgedSidebarIds = Object.create(null)
var hiddenReconcileTimer = null
var PURGED_HIDDEN_KEY = 'dsh-session-manager:purged-hidden'

function loadPurgedSidebarIds() {
  try {
    if (typeof localStorage === 'undefined') return
    var raw = localStorage.getItem(PURGED_HIDDEN_KEY)
    if (!raw) return
    var list = JSON.parse(raw)
    if (!Array.isArray(list)) return
    for (var i = 0; i < list.length; i++) if (typeof list[i] === 'string') purgedSidebarIds[list[i]] = true
  } catch (e) { /* local-only optimisation; ignore unavailable storage */ }
}

function storePurgedSidebarIds() {
  try {
    if (typeof localStorage === 'undefined') return
    var ids = Object.keys(purgedSidebarIds)
    if (ids.length > 300) ids = ids.slice(ids.length - 300)
    localStorage.setItem(PURGED_HIDDEN_KEY, JSON.stringify(ids))
  } catch (e) { /* ignore */ }
}

function removeSessionFromCatalog(sessionId) {
  var service = sessionsService
  if (!service || typeof service.handleSessionRemoved !== 'function') return false
  try {
    service.handleSessionRemoved(String(sessionId))
    return true
  } catch (e) {
    console.warn('dsh-session-manager: failed to hide a session from the sidebar', e)
    return false
  }
}

/**
 * Hide one id from the client Session catalog. `permanent` additionally keeps
 * it hidden across page reloads for the lifetime of this browser origin.
 */
function hideSessionInSidebar(sessionId, permanent) {
  var id = String(sessionId)
  if (permanent) {
    purgedSidebarIds[id] = true
    storePurgedSidebarIds()
  } else {
    trashedSidebarIds[id] = true
  }
  return removeSessionFromCatalog(id)
}

function reconcileHiddenCatalog() {
  hiddenReconcileTimer = null
  var service = sessionsService
  if (!service || typeof service.handleSessionRemoved !== 'function') return
  var snapshot = null
  try {
    snapshot = service.list && typeof service.list.getSnapshot === 'function' ? service.list.getSnapshot() : null
  } catch (e) { snapshot = null }
  var ids = snapshot && Array.isArray(snapshot.ids) ? snapshot.ids : []
  for (var i = 0; i < ids.length; i++) {
    var id = ids[i]
    if (trashedSidebarIds[id] === true || purgedSidebarIds[id] === true) removeSessionFromCatalog(id)
  }
}

function scheduleHiddenCatalogReconcile() {
  if (hiddenReconcileTimer !== null) return
  hiddenReconcileTimer = setTimeout(function () { hiddenReconcileTimer = null; reconcileHiddenCatalog() }, 0)
}

/**
 * Refresh the trashed-id set from the plugin API and remove any of those ids
 * that reappear in the client catalog. Never re-lists the Host by itself.
 */
function hideTrashedSessionsFromSidebar() {
  if (!sessionsService || typeof fetch !== 'function') return Promise.resolve()
  return fetch('/session-manager/api/trash')
    .then(function (res) { return res.json() })
    .then(function (json) {
      var next = Object.create(null)
      var items = json && json.ok !== false && json.data && Array.isArray(json.data.items) ? json.data.items : []
      for (var i = 0; i < items.length; i++) {
        if (items[i] && typeof items[i].id === 'string') next[items[i].id] = true
      }
      trashedSidebarIds = next
      reconcileHiddenCatalog()
    })
    .catch(function (e) {
      console.warn('dsh-session-manager: failed to reconcile trashed sessions in sidebar', e)
    })
}

function refreshSidebarSessions() {
  var service = sessionsService
  if (!service || typeof service.refresh !== 'function') return Promise.resolve()
  try {
    // Drop the stale trashed-id set BEFORE refreshing the Host list: otherwise
    // the list subscription would briefly see the restored Session as hidden
    // and remove it again before the updated recycle-bin list arrives.
    return hideTrashedSessionsFromSidebar()
      .then(function () { return Promise.resolve(service.refresh()) })
      .catch(function (e) {
        console.warn('dsh-session-manager: session list refresh failed', e)
      })
      .then(function () { return hideTrashedSessionsFromSidebar() })
  } catch (e) {
    console.warn('dsh-session-manager: session list refresh failed', e)
    return Promise.resolve()
  }
}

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

function formatDateTime(iso) {
  var d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  function pad(n) { return n < 10 ? '0' + n : String(n) }
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

function formatBytes(n) {
  if (typeof n !== 'number' || !isFinite(n) || n < 0) return ''
  if (n < 1024) return n + ' B'
  var units = ['KB', 'MB', 'GB', 'TB']
  var value = n
  var index = -1
  do { value = value / 1024; index++ } while (value >= 1024 && index < units.length - 1)
  return (value >= 10 ? value.toFixed(0) : value.toFixed(1)) + ' ' + units[index]
}

/** Parse a JSON response and throw user-facing API errors. */
function readJsonResponse(res) {
  return res.json().catch(function () { return null }).then(function (json) {
    if (res.ok === false || !json || json.ok === false) {
      var error = new Error(json && json.error ? String(json.error) : '操作失败，请重试')
      error.userFacing = Boolean(json && json.error)
      error.json = json
      throw error
    }
    return json
  })
}

function postJson(path, body) {
  return fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  }).then(readJsonResponse)
}

function getJson(path) {
  return fetch(path).then(readJsonResponse)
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
.dshsm-trashDialog{width:min(640px,100%)}
.dshsm-trashPanel{display:flex;flex-direction:column;gap:10px}
.dshsm-trashHead{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.dshsm-trashCount{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.dshsm-trashTools{display:flex;align-items:center;gap:8px;margin-left:auto;flex-wrap:wrap}
.dshsm-retentionLabel{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.dshsm-select{font:inherit;font-size:12px;height:28px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);padding:0 6px}
.dshsm-select:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.dshsm-trashMain{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.dshsm-trashMeta{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsm-modalBody{display:flex;flex-direction:column;gap:10px}
.dshsm-purgeIntro{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dshsm-purgeSection{display:flex;flex-direction:column;gap:5px}
.dshsm-purgeSectionTitle{margin:0;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.dshsm-purgeHeader{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dshsm-purgeActions{display:flex;gap:6px}
.dshsm-purgeEntryTitle{margin:6px 0 2px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dshsm-purgeHint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dshsm-checkList{max-height:240px;overflow:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:8px}
.dshsm-checkItem{display:flex;gap:8px;align-items:flex-start;padding:7px 10px;border-top:1px solid var(--dsw-alias-border-l1);font-size:12px;line-height:18px;cursor:pointer}
.dshsm-checkItem:first-child{border-top:0}
.dshsm-checkItem[data-locked='true']{cursor:default;opacity:.7}
.dshsm-checkItem input{margin:3px 0 0;flex:none}
.dshsm-checkItemNested{padding-left:26px}
.dshsm-group{border-top:1px solid var(--dsw-alias-border-l1)}
.dshsm-group:first-child{border-top:0}
.dshsm-groupHeader{display:flex;gap:8px;align-items:flex-start;justify-content:space-between;padding:7px 10px;background:var(--dsw-alias-fill-l1)}
.dshsm-groupCheck{display:flex;gap:8px;align-items:flex-start;flex:1;min-width:0;cursor:pointer}
.dshsm-groupCheck input{margin:3px 0 0;flex:none}
.dshsm-groupMain{display:flex;flex-direction:column;gap:1px;min-width:0}
.dshsm-groupPath{font-size:12px;font-weight:600;line-height:18px;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.dshsm-groupMeta{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.dshsm-groupFiles{border-top:1px solid var(--dsw-alias-border-l1)}
.dshsm-checkMain{min-width:0;display:flex;flex-direction:column;gap:2px}
.dshsm-checkPath{word-break:break-all;color:var(--dsw-alias-label-primary)}
.dshsm-checkNote{color:var(--dsw-alias-label-tertiary);font-size:11px}
.dshsm-headerTrash{display:inline-flex;align-items:center;justify-content:center}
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
var OPEN_TRASH_EVENT = 'dsh-session-manager:open-trash'
var TRASH_CHANGED_EVENT = 'dsh-session-manager:trash-changed'
var SEARCH_DELETE_SELECTOR = '[data-dsh-session-manager="search-delete"]'
var TRASH_ICON_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v5M14 11v5"/></svg>'

function TrashIcon(props) {
  var size = props && props.size ? props.size : 14
  var line = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }
  return h('svg', Object.assign({ viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': true }, line),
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
 * "Delete" now moves the Session into the plugin recycle bin.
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
    return postJson('/session-manager/api/delete', { sessionId: current.id })
      .then(function () {
        setBusy(false)
        setRequest(null)
        hideSessionInSidebar(current.id)
        hideTrashedSessionsFromSidebar()
      })
      .catch(function (e) {
        if (!(e && e.userFacing)) console.warn('dsh-session-manager: move to trash failed', e)
        setBusy(false)
        setError(e && e.userFacing ? e.message : '移入回收站失败，请重试')
      })
  }

  return h(Modal, {
    open: true,
    onClose: close,
    title: '移入回收站',
    closeLabel: '关闭',
    description: '确定将会话“' + request.title + '”移入回收站吗？之后可在“回收站”中还原或永久删除。',
    className: 'dshsm-dialog',
    footer: div({ style: { display: 'flex', gap: 8 } },
      h(Button, { variant: 'outline', disabled: busy, onClick: close }, '取消'),
      h(Button, { variant: 'outline', className: 'dshsm-danger', disabled: busy, onClick: confirm }, busy ? '移入中…' : '移入回收站'),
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
    title: '删除（移入回收站）',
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
  deleteButton.title = '删除（移入回收站）'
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

function initialSelectionFor(entries) {
  var selection = {}
  entries.forEach(function (entry) {
    var chosen = {}
    ;(entry.workspaceFiles || []).forEach(function (file) {
      if (file.selected === true && file.locked !== true) chosen[file.path] = true
    })
    selection[entry.id] = chosen
  })
  return selection
}

function fileGroupKey(filePath) {
  var parts = String(filePath || '').split('/')
  parts.pop()
  if (parts.length <= 2) return parts.join('/')
  return parts.slice(0, 2).join('/')
}

function fileGroupLabel(key) {
  return key === '' ? '工作区根目录' : key + '/'
}

function fileGroupDisplayPath(filePath, groupKey) {
  if (groupKey === '') return filePath
  var prefix = groupKey + '/'
  return filePath.indexOf(prefix) === 0 ? filePath.slice(prefix.length) : filePath
}

function groupFilesByDirectory(files) {
  var groups = []
  var index = {}
  files.forEach(function (file) {
    var key = fileGroupKey(file.path)
    if (!Object.prototype.hasOwnProperty.call(index, key)) {
      index[key] = groups.length
      groups.push({ key: key, label: fileGroupLabel(key), files: [] })
    }
    groups[index[key]].files.push(file)
  })
  return groups
}

function fileStatusLabel(file) {
  if (file.locked === true) {
    return typeof file.note === 'string' && file.note.indexOf('修改') >= 0 ? '已保留 · 之后被修改' : '已保留'
  }
  if (file.source === 'journal') return file.selected === true ? '已确认新建' : '已记录'
  if (file.source === 'log') return '日志推断'
  if (file.source === 'scan') return '时间窗推断'
  return ''
}

/**
 * Confirmation for permanent deletion / emptying the recycle bin. It lists the
 * workspace files the host proposes to delete. Tracked journal files are
 * pre-checked only while unchanged; legacy log-inferred files start unchecked.
 */
function PurgePreviewDialog(props) {
  var entries = props.preview || []
  var selectionState = React.useState(function () { return initialSelectionFor(entries) })
  var selection = selectionState[0]
  var setSelection = selectionState[1]
  var expandedState = React.useState(function () { return {} })
  var expandedGroups = expandedState[0]
  var setExpandedGroups = expandedState[1]
  var single = entries.length === 1
  var selectedTotal = 0
  entries.forEach(function (entry) { selectedTotal += Object.keys(selection[entry.id] || {}).length })

  function toggle(entryId, path, checked) {
    setSelection(function (prev) {
      var next = Object.assign({}, prev)
      next[entryId] = Object.assign({}, prev[entryId] || {})
      if (checked) next[entryId][path] = true
      else delete next[entryId][path]
      return next
    })
  }

  function selectAllUnlocked(checked) {
    setSelection(function () {
      var next = {}
      entries.forEach(function (entry) {
        var chosen = {}
        if (checked) {
          ;(entry.workspaceFiles || []).forEach(function (file) {
            if (file.locked !== true) chosen[file.path] = true
          })
        }
        next[entry.id] = chosen
      })
      return next
    })
  }

  function toggleGroup(entryId, group, checked) {
    setSelection(function (prev) {
      var next = Object.assign({}, prev)
      next[entryId] = Object.assign({}, prev[entryId] || {})
      group.files.forEach(function (file) {
        if (file.locked === true) return
        if (checked) next[entryId][file.path] = true
        else delete next[entryId][file.path]
      })
      return next
    })
  }

  function groupIsExpanded(entryId, group, map) {
    var key = entryId + '\u0000' + group.key
    if (Object.prototype.hasOwnProperty.call(map, key)) return map[key]
    return group.files.length <= 8
  }

  function toggleGroupExpanded(entryId, group) {
    setExpandedGroups(function (prev) {
      var key = entryId + '\u0000' + group.key
      var next = Object.assign({}, prev)
      next[key] = !groupIsExpanded(entryId, group, prev)
      return next
    })
  }

  function renderFileRow(entry, file, group) {
    var locked = file.locked === true
    var checked = Boolean(selection[entry.id] && selection[entry.id][file.path])
    var disabled = props.busy || locked
    var status = fileStatusLabel(file)
    var sizeText = typeof file.size === 'number' ? formatBytes(file.size) : ''
    var displayPath = group ? fileGroupDisplayPath(file.path, group.key) : file.path
    var note = locked ? (file.note || status) : status
    return h('label', {
      key: entry.id + ':' + file.path,
      className: group ? 'dshsm-checkItem dshsm-checkItemNested' : 'dshsm-checkItem',
      'data-locked': locked ? 'true' : undefined,
    },
      h('input', {
        type: 'checkbox', checked: checked, disabled: disabled,
        onChange: function (event) { toggle(entry.id, file.path, event.target.checked) },
      }),
      div({ className: 'dshsm-checkMain' },
        span({ className: 'dshsm-checkPath' }, displayPath),
        span({ className: 'dshsm-checkNote' }, note + (sizeText ? (note ? ' · ' : '') + sizeText : '')),
      ),
    )
  }

  var listItems = []
  entries.forEach(function (entry) {
    var files = entry.workspaceFiles || []
    if (!single) {
      listItems.push(h('div', { key: 'title-' + entry.id, className: 'dshsm-purgeEntryTitle' }, entry.title || entry.id))
    }
    if (files.length === 0) {
      listItems.push(p({ key: 'none-' + entry.id, className: 'dshsm-purgeHint' }, '没有可清理的工作区文件。'))
      return
    }
    var groups = groupFilesByDirectory(files)
    groups.forEach(function (group) {
      if (group.files.length === 1) {
        listItems.push(renderFileRow(entry, group.files[0], null))
        return
      }
      var unlocked = group.files.filter(function (file) { return file.locked !== true })
      var selectedInGroup = 0
      var bytes = 0
      group.files.forEach(function (file) {
        if (selection[entry.id] && selection[entry.id][file.path]) selectedInGroup += 1
        if (typeof file.size === 'number') bytes += file.size
      })
      var allSelected = unlocked.length > 0 && unlocked.every(function (file) {
        return Boolean(selection[entry.id] && selection[entry.id][file.path])
      })
      var expanded = groupIsExpanded(entry.id, group, expandedGroups)
      var meta = group.files.length + ' 个文件' + (bytes > 0 ? ' · ' + formatBytes(bytes) : '')
      if (selectedInGroup > 0) meta += ' · 已选 ' + selectedInGroup
      var rows = expanded ? group.files.map(function (file) { return renderFileRow(entry, file, group) }) : null
      listItems.push(h('div', { key: 'group-' + entry.id + ':' + group.key, className: 'dshsm-group' },
        h('div', { className: 'dshsm-groupHeader' },
          h('label', { className: 'dshsm-groupCheck' },
            h('input', {
              type: 'checkbox', checked: allSelected, disabled: props.busy || unlocked.length === 0,
              'aria-label': '选择目录 ' + group.label,
              onChange: function (event) { toggleGroup(entry.id, group, event.target.checked) },
            }),
            div({ className: 'dshsm-groupMain' },
              span({ className: 'dshsm-groupPath' }, group.label),
              span({ className: 'dshsm-groupMeta' }, meta),
            ),
          ),
          h(Button, { variant: 'outline', size: 'sm', disabled: props.busy, onClick: function () { toggleGroupExpanded(entry.id, group) } }, expanded ? '收起' : '展开'),
        ),
        rows ? div({ className: 'dshsm-groupFiles' }, rows) : null,
      ))
    })
  })

  var title = single ? '永久删除会话' : '清空回收站'
  var description = single
    ? '确定永久删除会话“' + (entries[0].title || entries[0].id) + '”吗？此操作不可恢复。'
    : '确定永久清空回收站中的 ' + entries.length + ' 个会话吗？此操作不可恢复。'

  return h(Modal, {
    open: true,
    onClose: props.onCancel,
    title: title,
    closeLabel: '关闭',
    description: description,
    className: 'dshsm-dialog dshsm-trashDialog',
    footer: div({ style: { display: 'flex', gap: 8 } },
      h(Button, { variant: 'outline', disabled: props.busy, onClick: props.onCancel }, '取消'),
      h(Button, {
        variant: 'outline', className: 'dshsm-danger', disabled: props.busy,
        onClick: function () {
          var selections = entries.map(function (entry) {
            return { id: entry.id, files: Object.keys(selection[entry.id] || {}) }
          })
          return props.onConfirm(selections)
        },
      }, props.busy ? (single ? '删除中…' : '清空中…') : (single ? '永久删除' : '清空回收站')),
    ),
  },
    div({ className: 'dshsm-modalBody' },
      p({ className: 'dshsm-purgeIntro' }, '将同时移除 DSH 本地数据：会话目录、项目缓存记录、仅该会话使用的附件，以及可重建的请求图片缓存。'),
      div({ className: 'dshsm-purgeSection' },
        div({ className: 'dshsm-purgeHeader' },
          span({ className: 'dshsm-purgeSectionTitle' }, '工作区文件（已选 ' + selectedTotal + ' 个）'),
          div({ className: 'dshsm-purgeActions' },
            h(Button, { variant: 'outline', size: 'sm', disabled: props.busy, onClick: function () { selectAllUnlocked(true) } }, '全选可清理项'),
            h(Button, { variant: 'outline', size: 'sm', disabled: props.busy, onClick: function () { selectAllUnlocked(false) } }, '取消全选'),
          ),
        ),
        div({ className: 'dshsm-checkList' }, listItems),
      ),
      p({ className: 'dshsm-purgeHint' }, '按目录分组；文件较多的目录默认收起，勾选目录即选中其中全部可清理文件（已保留的除外）。未勾选的文件会保留；按时间窗推断的会话产出默认不勾选，请核对后再选；自动清理只删除已确认无误的新建文件。'),
      props.error ? p({ className: 'dshsm-error', role: 'alert' }, props.error) : null,
    ),
  )
}

/** Recycle bin list, shared by the Settings tab and the sidebar overlay. */
function TrashPanel(props) {
  var onChanged = props && props.onChanged ? props.onChanged : function () {}
  var stateHook = React.useState({
    loading: true, items: [], retentionDays: 7, error: null, actionError: null, busy: false, preview: null, previewError: null,
  })
  var s = stateHook[0]
  var set = stateHook[1]

  function load() {
    set(function (prev) { return Object.assign({}, prev, { loading: true, error: null }) })
    return getJson('/session-manager/api/trash')
      .then(function (json) {
        var data = json.data || {}
        set(function (prev) {
          return Object.assign({}, prev, {
            loading: false,
            items: data.items || [],
            retentionDays: typeof data.retentionDays === 'number' ? data.retentionDays : prev.retentionDays,
          })
        })
      })
      .catch(function (e) {
        set(function (prev) {
          return Object.assign({}, prev, { loading: false, error: e && e.userFacing ? e.message : '加载回收站失败，请重试' })
        })
      })
  }

  React.useEffect(function () { load() }, [])

  function changeRetention(event) {
    var next = Number(event && event.target ? event.target.value : event)
    set(function (prev) { return Object.assign({}, prev, { busy: true, actionError: null }) })
    return postJson('/session-manager/api/trash/settings', { retentionDays: next })
      .then(function (json) {
        var data = json.data || {}
        set(function (prev) {
          return Object.assign({}, prev, {
            busy: false,
            items: data.items || [],
            retentionDays: typeof data.retentionDays === 'number' ? data.retentionDays : next,
          })
        })
        onChanged()
      })
      .catch(function (e) {
        set(function (prev) {
          return Object.assign({}, prev, { busy: false, actionError: e && e.userFacing ? e.message : '保存保留期限失败，请重试' })
        })
      })
  }

  function openPreview(ids) {
    if (ids.length === 0) return
    set(function (prev) { return Object.assign({}, prev, { busy: true, actionError: null, previewError: null }) })
    return postJson('/session-manager/api/trash/preview', { ids: ids })
      .then(function (json) {
        set(function (prev) {
          return Object.assign({}, prev, { busy: false, preview: (json.data && json.data.entries) || [] })
        })
      })
      .catch(function (e) {
        set(function (prev) {
          return Object.assign({}, prev, { busy: false, actionError: e && e.userFacing ? e.message : '读取清理清单失败，请重试' })
        })
      })
  }

  function openPreviewOne(id) { return openPreview([id]) }
  function openPreviewAll() { return openPreview(s.items.map(function (item) { return item.id })) }

  function closePreview() {
    if (s.busy) return
    set(function (prev) { return Object.assign({}, prev, { preview: null, previewError: null }) })
  }

  function confirmPurge(selections) {
    set(function (prev) { return Object.assign({}, prev, { busy: true, previewError: null }) })
    return fetch('/session-manager/api/trash/purge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ selections: selections }),
    })
      .then(function (res) { return res.json().catch(function () { return null }).then(function (json) { return { res: res, json: json } }) })
      .then(function (out) {
        var json = out.json || {}
        var results = json.results || []
        var failed = results.filter(function (result) { return result.ok !== true })
        var message = failed.length
          ? '部分会话未能永久删除：' + failed.map(function (result) { return result.id + (result.error ? '（' + result.error + '）' : '') }).join('；')
          : null
        set(function (prev) {
          return Object.assign({}, prev, { busy: false, preview: null, previewError: null, actionError: message })
        })
        for (var i = 0; i < selections.length; i++) hideSessionInSidebar(selections[i].id, true)
        hideTrashedSessionsFromSidebar()
        load()
        onChanged()
      })
      .catch(function (e) {
        set(function (prev) {
          return Object.assign({}, prev, { busy: false, previewError: e && e.userFacing ? e.message : '永久删除失败，请重试' })
        })
      })
  }

  function restore(id) {
    set(function (prev) { return Object.assign({}, prev, { busy: true, actionError: null }) })
    return postJson('/session-manager/api/trash/restore', { id: id })
      .then(function () {
        set(function (prev) { return Object.assign({}, prev, { busy: false }) })
        refreshSidebarSessions()
        load()
        onChanged()
      })
      .catch(function (e) {
        set(function (prev) {
          return Object.assign({}, prev, { busy: false, actionError: e && e.userFacing ? e.message : '还原失败，请重试' })
        })
      })
  }

  function renderItem(item) {
    var parts = []
    if (item.deletedAt) parts.push('删除于 ' + formatDateTime(item.deletedAt))
    if (typeof item.sizeBytes === 'number' && item.sizeBytes > 0) parts.push(formatBytes(item.sizeBytes))
    if (item.archived) parts.push('原为已归档')
    return div({ key: item.id, className: 'dshsm-row dshsm-trashRow' },
      div({ className: 'dshsm-trashMain' },
        span({ className: 'dshsm-rowTitle', title: item.sessionId }, item.title || item.sessionId),
        span({ className: 'dshsm-trashMeta' }, parts.join(' · ')),
      ),
      div({ className: 'dshsm-rowActions' },
        h(Button, { variant: 'outline', size: 'sm', disabled: s.busy, onClick: function () { restore(item.id) } }, '还原'),
        h(Button, { variant: 'outline', size: 'sm', className: 'dshsm-danger', disabled: s.busy, onClick: function () { openPreviewOne(item.id) } }, '永久删除'),
      ),
    )
  }

  var groups = []
  var groupIndex = {}
  s.items.forEach(function (item) {
    var key = String(item.workspacePath || '') + '|' + String(item.workspaceTitle || '')
    var group = groupIndex[key]
    if (!group) {
      group = {
        key: key,
        title: item.workspaceTitle || '未归组工作区',
        path: item.workspacePath || '',
        items: [],
      }
      groupIndex[key] = group
      groups.push(group)
    }
    group.items.push(item)
  })

  var cards = groups.map(function (group) {
    return div({ key: group.key, className: 'dshsm-card' },
      div({ className: 'dshsm-cardHead' },
        span({ className: 'dshsm-cardName', title: group.title }, group.title),
        span({ className: 'dshsm-cardPath', title: group.path }, group.path),
        span({ className: 'dshsm-cardCount' }, group.items.length + ' 个会话'),
      ),
      div({ className: 'dshsm-rows' }, group.items.map(renderItem)),
    )
  })

  return div({ className: 'dshsm-trashPanel' },
    div({ className: 'dshsm-trashHead' },
      span({ className: 'dshsm-trashCount' }, s.loading ? '加载中…' : (s.items.length + ' 个已删除会话')),
      div({ className: 'dshsm-trashTools' },
        h('label', { className: 'dshsm-retentionLabel' }, '自动清理'),
        h('select', {
          className: 'dshsm-select', 'aria-label': '自动清理保留期限', value: String(s.retentionDays), disabled: s.busy,
          onChange: changeRetention,
        },
          h('option', { value: '3' }, '3 天后'),
          h('option', { value: '7' }, '7 天后'),
          h('option', { value: '30' }, '30 天后'),
          h('option', { value: '0' }, '永久保留'),
        ),
        h(Button, {
          variant: 'outline', size: 'sm', className: 'dshsm-danger',
          disabled: s.busy || s.items.length === 0, onClick: openPreviewAll,
        }, '清空回收站'),
      ),
    ),
    s.actionError ? p({ className: 'dshsm-error', role: 'alert' }, s.actionError) : null,
    s.error ? p({ className: 'dshsm-error', role: 'alert' }, s.error) : null,
    s.loading
      ? p({ className: 'dshsm-loading' }, '加载中…')
      : (s.items.length === 0
        ? p({ className: 'dshsm-empty' }, '回收站是空的')
        : div({ className: 'dshsm-cards' }, cards)),
    s.preview
      ? h(PurgePreviewDialog, {
          key: s.preview.map(function (entry) { return entry.id }).join(','),
          preview: s.preview, busy: s.busy, error: s.previewError,
          onCancel: closePreview, onConfirm: confirmPurge,
        })
      : null,
  )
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
    return getJson('/session-manager/api/list')
      .then(function (json) {
        set(function (prev) { return Object.assign({}, prev, { groups: json.data || [], loading: false }) })
      })
      .catch(function (e) {
        set(function (prev) { return Object.assign({}, prev, { error: e && e.message ? String(e.message) : String(e), loading: false }) })
      })
  }

  function commit(path, body) {
    set(function (prev) { return Object.assign({}, prev, { busy: true, error: null }) })
    return postJson(path, body || {})
      .then(function () {
        set(function (prev) { return Object.assign({}, prev, { busy: false, confirm: undefined }) })
        if (body && typeof body.sessionId === 'string' && path === '/session-manager/api/delete') hideSessionInSidebar(body.sessionId)
        hideTrashedSessionsFromSidebar()
        return refresh()
      })
      .catch(function (e) {
        set(function (prev) { return Object.assign({}, prev, { busy: false, confirm: undefined, error: e && e.message ? String(e.message) : String(e) }) })
      })
  }

  React.useEffect(function () {
    refresh()
    function onTrashChanged() { refresh() }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener(TRASH_CHANGED_EVENT, onTrashChanged)
      return function () { window.removeEventListener(TRASH_CHANGED_EVENT, onTrashChanged) }
    }
  }, [])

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
          title: '移入回收站',
          description: '确定将会话“' + titleOf(session) + '”移入回收站吗？之后可在“回收站”中还原或永久删除。',
          confirmLabel: '移入回收站',
          busyLabel: '移入中…',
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

  var content
  if (s.tab === 'trash') {
    content = h(TrashPanel, { onChanged: refresh })
  } else if (s.loading) {
    content = p({ className: 'dshsm-loading' }, '加载中…')
  } else if (expandedGroups.length === 0) {
    content = p({ className: 'dshsm-empty' }, isArchived ? '暂无归档会话' : '暂无未归档会话')
  } else {
    content = div({ className: 'dshsm-cards' }, expandedGroups.map(function (g) { return renderCard(g, isArchived) }))
  }

  return div({ className: 'dshsm-section' },
    h('h2', { className: 'dshsm-heading' }, '会话管理'),
    p({ className: 'dshsm-intro' }, '按工作区分组展示会话，支持归档、取消归档；删除的会话先进入回收站。'),
    div({ className: 'dshsm-tabs', role: 'tablist' },
      h('button', {
        type: 'button', role: 'tab', className: 'dshsm-tab',
        'aria-selected': s.tab === 'active', 'data-active': s.tab === 'active' ? 'true' : undefined,
        onClick: function () { setTab('active') },
      }, '未归档'),
      h('button', {
        type: 'button', role: 'tab', className: 'dshsm-tab',
        'aria-selected': s.tab === 'archived', 'data-active': s.tab === 'archived' ? 'true' : undefined,
        onClick: function () { setTab('archived') },
      }, '归档'),
      h('button', {
        type: 'button', role: 'tab', className: 'dshsm-tab',
        'aria-selected': s.tab === 'trash', 'data-active': s.tab === 'trash' ? 'true' : undefined,
        onClick: function () { setTab('trash') },
      }, '回收站'),
    ),
    s.error ? p({ className: 'dshsm-error' }, s.error) : null,
    content,
    renderConfirm(),
  )
}

/** Trash icon in the workspace section header, immediately after "+". */
function WorkspaceTrashActionButton() {
  return h('button', {
    type: 'button',
    className: 'dshsm-headerTrash',
    'aria-label': '回收站',
    title: '回收站',
    'data-dsh-session-manager': 'header-trash',
    onClick: function () {
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent(OPEN_TRASH_EVENT))
      }
    },
  }, h(TrashIcon, { size: 16 }))
}

/** Sidebar-openable recycle bin; lives in the frame-wide overlay slot. */
function TrashOverlayHost() {
  var openState = React.useState(false)
  var open = openState[0]
  var setOpen = openState[1]

  React.useEffect(function () {
    function onOpen() { setOpen(true) }
    window.addEventListener(OPEN_TRASH_EVENT, onOpen)
    return function () { window.removeEventListener(OPEN_TRASH_EVENT, onOpen) }
  }, [])

  if (!open) return null
  function close() { setOpen(false) }
  function changed() {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try { window.dispatchEvent(new CustomEvent(TRASH_CHANGED_EVENT)) } catch (e) { /* ignore */ }
    }
  }
  return h(Modal, {
    open: true,
    onClose: close,
    title: '回收站',
    closeLabel: '关闭',
    description: '已移入回收站的会话，可还原或永久删除。',
    className: 'dshsm-dialog dshsm-trashDialog',
  }, h(TrashPanel, { onChanged: changed, inOverlay: true }))
}

// The one top-level Settings nav row this plugin owns, sibling of 插件(Plugins).
var inject = ['slots', 'sessions']

function apply(ctx) {
  sessionsService = ctx.sessions || null
  loadPurgedSidebarIds()
  if (sessionsService && sessionsService.list && typeof sessionsService.list.subscribe === 'function') {
    var unsubscribeHiddenFilter = sessionsService.list.subscribe(scheduleHiddenCatalogReconcile)
    if (typeof unsubscribeHiddenFilter === 'function') {
      ctx.effect(function () { return unsubscribeHiddenFilter }, 'dsh-session-manager: hidden trashed session filter')
    }
  }
  // Reconcile once after loading/reloading the plugin: hide entries already in
  // the recycle bin that a live Host Session would still contribute to the
  // sidebar catalog. Restoring explicitly refreshes the full Host list.
  hideTrashedSessionsFromSidebar()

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
      label: function () { return '移入回收站' },
    },
    SessionDeleteConfirmHost,
  ))

  // The shipped WorkspaceBrowser renders this list in its wide header right
  // after the Add workspace button and styles its plain buttons itself.
  ctx.slots.inject('sidebar.workspaces.header.action', () => ctx.slots.register(
    {
      name: 'sidebar.workspaces.header.action',
      id: 'session-manager.trash',
      order: 100,
      label: function () { return '回收站' },
    },
    WorkspaceTrashActionButton,
  ))

  ctx.slots.inject('shell.overlay', () => ctx.slots.register(
    {
      name: 'shell.overlay',
      id: 'session-manager.trash-overlay',
      order: 61,
      label: function () { return '回收站' },
    },
    TrashOverlayHost,
  ))

  ctx.effect(() => installArchivedSearchDeleteActions(), 'dsh-session-manager: archived search delete action')
}

module.exports = { apply: apply, inject: inject }

return module.exports; } });
