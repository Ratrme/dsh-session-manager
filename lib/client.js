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
 * "会话管理" registers as a standalone main panel in the sidebar's global
 * panel list (and as a top-level `settings.section`, sibling of 插件(Plugins)).
 * It reads/writes through the `/session-manager/api/*` JSON API served by the
 * host half. Deleting moves a Session into the plugin recycle bin; permanent
 * deletion lives in the recycle bin and requires confirming a generated file
 * preview.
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

function sessionListSnapshot() {
  var service = sessionsService
  if (!service || !service.list || typeof service.list.getSnapshot !== 'function') return null
  try { return service.list.getSnapshot() } catch (e) { return null }
}

/** The Session currently bound to the main view (the one DSH clears on archive). */
function currentMainSessionId() {
  var snapshot = sessionListSnapshot()
  var byId = snapshot && snapshot.byId
  if (!byId || typeof byId !== 'object') return null
  var ids = Object.keys(byId)
  for (var i = 0; i < ids.length; i++) {
    var summary = byId[ids[i]]
    if (summary && summary.retainedBy && summary.retainedBy.mainView > 0) return String(summary.id || ids[i])
  }
  return null
}

/**
 * Pick another non-blank, non-archived Session to hold the main view before
 * archiving the Session currently shown. DSH clears a main view whose Session
 * is archived, and inside Settings that clearing dismisses the whole modal.
 */
function fallbackSessionFor(targetId, workspaceId, groups) {
  var snapshot = sessionListSnapshot()
  var byId = snapshot && snapshot.byId && typeof snapshot.byId === 'object' ? snapshot.byId : null
  function usable(id) {
    if (!id || id === targetId) return false
    if (byId === null) return true
    var summary = byId[id]
    return Boolean(summary) && summary.blank !== true
  }
  var ordered = []
  var list = Array.isArray(groups) ? groups : []
  var preferred = list.find(function (group) { return group && group.workspaceId === workspaceId })
  if (preferred) ordered.push(preferred)
  for (var i = 0; i < list.length; i++) if (list[i] && list[i] !== preferred) ordered.push(list[i])
  for (var g = 0; g < ordered.length; g++) {
    var sessions = Array.isArray(ordered[g].sessions) ? ordered[g].sessions : []
    for (var j = 0; j < sessions.length; j++) {
      var candidate = sessions[j]
      if (candidate && candidate.archived !== true && usable(candidate.id)) return candidate.id
    }
  }
  return null
}

/**
 * Open the Settings dialog directly on this plugin's section. The navigation
 * service is optional and exists only while the current Peer may open
 * Settings, so resolve it lazily at click time.
 */
function openSessionManagerSettings() {
  var navigation = null
  try {
    navigation = clientContext && typeof clientContext.get === 'function'
      ? clientContext.get('settingsNavigation')
      : null
  } catch (e) {
    navigation = null
  }
  if (navigation && typeof navigation.open === 'function') {
    navigation.open({ section: SETTINGS_SECTION_ID })
    return true
  }
  console.warn('dsh-session-manager: settingsNavigation is unavailable')
  return false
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
.dshsm-section{display:flex;flex-direction:column;color:var(--dsw-alias-label-primary);font-family:inherit}
.dshsm-section[data-mode='settings']{max-width:900px}
.dshsm-section[data-mode='page']{flex:1;min-height:0;height:100%;overflow-y:auto;box-sizing:border-box;padding:34px clamp(20px,4vw,48px) 56px;background:var(--dsw-alias-bg-base)}
.dshsm-pageInner{display:flex;flex-direction:column;gap:18px;width:100%;max-width:1040px;margin:0 auto}
.dshsm-section[data-mode='settings'] .dshsm-pageInner{max-width:900px}
.dshsm-hero{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap}
.dshsm-heroMain{display:flex;align-items:flex-start;gap:14px;min-width:0}
.dshsm-heroIcon{width:46px;height:46px;border-radius:14px;display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary));background:color-mix(in srgb,var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary)) 13%,transparent);border:1px solid color-mix(in srgb,var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary)) 18%,transparent)}
.dshsm-section[data-mode='settings'] .dshsm-heroIcon{width:38px;height:38px;border-radius:12px}
.dshsm-titleBlock{display:flex;flex-direction:column;gap:4px;min-width:0}
.dshsm-eyebrow{margin:0;font-size:10px;line-height:14px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--dsw-alias-label-tertiary)}
.dshsm-heading{margin:0;font-size:18px;line-height:25px;font-weight:650;letter-spacing:-.01em}
.dshsm-pageTitle{margin:0;font-size:26px;line-height:33px;font-weight:650;letter-spacing:-.015em}
.dshsm-intro,.dshsm-pageSubtitle{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary);max-width:600px}
.dshsm-ghostBtn{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 11px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;transition:background .12s,color .12s,border-color .12s}
.dshsm-ghostBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dshsm-ghostBtn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.dshsm-ghostBtn:disabled{opacity:.55;cursor:default}
.dshsm-tabs{display:inline-flex;align-items:center;gap:3px;padding:4px;border-radius:12px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);align-self:flex-start;max-width:100%;box-sizing:border-box;flex-wrap:wrap}
.dshsm-tab{display:inline-flex;align-items:center;gap:7px;border:0;padding:7px 13px;border-radius:9px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:19px;font-weight:500;cursor:pointer;transition:background .14s,color .14s,box-shadow .14s}
.dshsm-tab:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.dshsm-tab[data-active='true']{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);box-shadow:0 1px 2px rgba(0,0,0,.08),0 0 0 1px var(--dsw-alias-border-l2)}
.dshsm-tab:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.dshsm-tabIcon{display:inline-flex;align-items:center;flex:none;color:currentColor;opacity:.85}
.dshsm-tabCount{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:18px;padding:0 6px;box-sizing:border-box;border-radius:9px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;font-weight:600}
.dshsm-tab[data-active='true'] .dshsm-tabCount{background:color-mix(in srgb,var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary)) 13%,transparent);color:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary))}
.dshsm-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dshsm-search{display:flex;align-items:center;gap:8px;height:36px;padding:0 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-tertiary);flex:1;min-width:200px;max-width:420px;box-sizing:border-box;transition:border-color .14s,box-shadow .14s}
.dshsm-search:focus-within{border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-business-primary) 13%,transparent)}
.dshsm-searchInput{flex:1;min-width:0;border:0;outline:0;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px}
.dshsm-searchInput::placeholder{color:var(--dsw-alias-label-tertiary)}
.dshsm-toolbarHint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.dshsm-cards{display:flex;flex-direction:column;gap:14px}
.dshsm-card{border:1px solid var(--dsw-alias-border-l2);border-radius:16px;background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-base));overflow:hidden}
.dshsm-cardHead{display:flex;align-items:center;gap:10px;padding:12px 16px;background:var(--dsw-alias-bg-layer-2);border-bottom:1px solid var(--dsw-alias-border-l1);min-width:0}
.dshsm-cardIcon{width:30px;height:30px;border-radius:9px;display:inline-flex;align-items:center;justify-content:center;flex:none;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary)}
.dshsm-cardIdentity{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.dshsm-cardName{font-size:13px;line-height:19px;font-weight:600;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsm-cardPath{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsm-cardCount{flex:none;font-size:11px;line-height:16px;font-weight:500;padding:2px 8px;border-radius:9px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.dshsm-rows{display:flex;flex-direction:column}
.dshsm-row{display:flex;align-items:center;gap:10px;padding:10px 16px;border-top:1px solid var(--dsw-alias-border-l1);font-size:13px;transition:background .12s}
.dshsm-row:first-child{border-top:0}
.dshsm-row:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2))}
.dshsm-rowGlyph{width:28px;height:28px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;flex:none;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-tertiary)}
.dshsm-rowMain{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.dshsm-rowTitle{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;font-weight:500}
.dshsm-rowMeta{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsm-rowActions{flex:none;display:inline-flex;align-items:center;gap:6px}
.dshsm-rowActions button{height:28px;padding:0 11px;border-radius:8px;font-size:12px;line-height:18px}
.dshsm-emptyState{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:42px 20px;border:1px dashed var(--dsw-alias-border-l2);border-radius:16px;text-align:center;background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 55%,transparent)}
.dshsm-emptyIcon{width:44px;height:44px;border-radius:14px;display:inline-flex;align-items:center;justify-content:center;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-tertiary);margin-bottom:4px}
.dshsm-emptyTitle{margin:0;font-size:14px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dshsm-emptyText{margin:0;font-size:12px;line-height:19px;color:var(--dsw-alias-label-tertiary);max-width:440px}
.dshsm-empty{margin:0;padding:12px;border:1px dashed var(--dsw-alias-border-l3);border-radius:8px;text-align:center;font-size:13px;color:var(--dsw-alias-label-tertiary)}
.dshsm-loading{margin:0;font-size:13px;color:var(--dsw-alias-label-tertiary)}
.dshsm-error{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
.dshsm-notice{display:flex;align-items:flex-start;gap:8px;padding:10px 12px;border-radius:10px;font-size:12px;line-height:19px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.dshsm-notice[data-tone='error']{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 28%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 7%,transparent)}
.dshsm-danger.dshsm-danger{border-color:var(--dsw-alias-state-error-primary);box-shadow:inset 0 0 0 var(--dsh-hairline-width,.5px) var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.dshsm-danger.dshsm-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}
.dshsm-rowDelete{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;margin:-4px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.dshsm-rowDelete>svg{width:14px;height:14px}
.dshsm-rowDelete:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary)}
.dshsm-rowDelete:focus-visible{outline:2px solid var(--dsw-alias-state-error-primary);outline-offset:-2px}
.dshsm-rowDelete:disabled{opacity:.5;cursor:default}
.dshsm-dialog{width:min(480px,calc(100vw - 32px))}
.dshsm-trashDialog{width:min(760px,calc(100vw - 32px))}
.dshsm-trashPanel{display:flex;flex-direction:column;gap:14px}
.dshsm-trashHead{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dshsm-trashSummary{display:flex;flex-direction:column;gap:2px;min-width:0}
.dshsm-trashCount{font-size:13px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dshsm-trashSub{font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary)}
.dshsm-trashTools{display:flex;align-items:center;gap:8px;margin-left:auto;flex-wrap:wrap}
.dshsm-trashTools button{height:30px;padding:0 11px;border-radius:9px;font-size:12px;line-height:18px}
.dshsm-headerAction{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:6px;background:transparent;color:inherit;cursor:pointer}
.dshsm-headerAction:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dshsm-headerAction:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.dshsm-trashMain{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.dshsm-trashMeta{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsm-purgeIntro{margin:0;font-size:12px;line-height:19px;color:var(--dsw-alias-label-tertiary)}
.dshsm-purgeSummary{display:flex;flex-direction:column;gap:10px;padding:13px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2)}
.dshsm-purgeSummaryTop{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.dshsm-purgeSummaryMain{display:flex;align-items:baseline;gap:7px;min-width:0}
.dshsm-purgeSummaryLabel{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dshsm-purgeSummaryValue{font-size:18px;line-height:24px;font-weight:650;letter-spacing:-.01em;color:var(--dsw-alias-label-primary)}
.dshsm-purgeSummarySize{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dshsm-purgeActions{display:flex;gap:6px;flex-wrap:wrap}
.dshsm-purgeActions button{height:26px;padding:0 8px;border-radius:7px;font-size:11px;line-height:16px}
.dshsm-linkBtn.dshsm-linkBtn{border-color:transparent;background:transparent;box-shadow:none;color:var(--dsw-alias-label-secondary);padding:0 6px}
.dshsm-linkBtn.dshsm-linkBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dshsm-purgeMeter{height:4px;border-radius:999px;background:var(--dsw-alias-bg-layer-3);overflow:hidden}
.dshsm-purgeMeterFill{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary));transition:width .2s ease}
.dshsm-purgeStats{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dshsm-statPill{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:999px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);white-space:nowrap}
.dshsm-statDot{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-tertiary);flex:none}
.dshsm-statPill[data-tone='brand'] .dshsm-statDot{background:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary))}
.dshsm-statPill[data-tone='warn'] .dshsm-statDot{background:var(--dsw-alias-state-warn-primary,var(--dsw-alias-state-business-primary))}
.dshsm-statPill[data-tone='muted']{color:var(--dsw-alias-label-tertiary)}
.dshsm-purgeFilters{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.dshsm-filterChip{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 9px;border:1px solid transparent;border-radius:999px;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:11px;line-height:16px;font-weight:500;cursor:pointer}
.dshsm-filterChip:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.dshsm-filterChip[data-active='true']{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l2)}
.dshsm-filterChip:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.dshsm-filterCount{font-size:10px;line-height:15px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.dshsm-purgeEntryTitle{margin:4px 2px 0;font-size:12px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dshsm-purgeHint{margin:0;font-size:12px;line-height:19px;color:var(--dsw-alias-label-tertiary)}
.dshsm-checkList{display:flex;flex-direction:column;gap:8px;max-height:340px;overflow:auto;border:0;border-radius:0;padding:1px 3px 1px 1px}
.dshsm-fileGroup{border:1px solid var(--dsw-alias-border-l2);border-radius:11px;background:var(--dsw-alias-bg-base);overflow:hidden;flex:none}
.dshsm-fileGroupSelected{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary)) 35%,var(--dsw-alias-border-l2))}
.dshsm-fileGroupPartial{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary)) 22%,var(--dsw-alias-border-l2))}
.dshsm-fileGroupHead{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 10px 9px 12px;background:var(--dsw-alias-bg-layer-2);min-width:0}
.dshsm-fileGroupSelected .dshsm-fileGroupHead{background:color-mix(in srgb,var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary)) 6%,var(--dsw-alias-bg-layer-2))}
.dshsm-fileGroupCheck{display:flex;align-items:center;gap:8px;min-width:0;flex:1;cursor:pointer}
.dshsm-fileGroupCheck input,.dshsm-fileCheck{width:14px;height:14px;margin:0;flex:none;accent-color:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary));cursor:pointer}
.dshsm-fileGroupCheck input:disabled,.dshsm-fileCheck:disabled{opacity:.5;cursor:default}
.dshsm-fileGroupLock{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;flex:none;color:var(--dsw-alias-label-tertiary)}
.dshsm-fileGroupFolder{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:8px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary);flex:none}
.dshsm-fileGroupText{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1}
.dshsm-fileGroupName{font-size:12.5px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsm-fileGroupMeta{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsm-fileGroupRight{display:inline-flex;align-items:center;gap:4px;flex:none}
.dshsm-fileGroupTag{display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:999px;font-size:10px;line-height:14px;font-weight:500;white-space:nowrap;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-tertiary)}
.dshsm-fileGroupTag[data-tone='brand']{color:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary));border-color:color-mix(in srgb,var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary)) 24%,transparent);background:color-mix(in srgb,var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary)) 8%,transparent)}
.dshsm-fileGroupTag[data-tone='warn']{color:var(--dsw-alias-state-warn-primary,var(--dsw-alias-label-secondary));border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,var(--dsw-alias-border-l2)) 25%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,var(--dsw-alias-border-l2)) 8%,transparent)}
.dshsm-chevronBtn{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;transition:background .12s,color .12s}
.dshsm-chevronBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dshsm-chevronBtn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.dshsm-chevronBtn[data-open='true'] svg{transform:rotate(90deg)}
.dshsm-fileGroupBody{border-top:1px solid var(--dsw-alias-border-l1);padding:3px 0;background:var(--dsw-alias-bg-base)}
.dshsm-fileRow{display:flex;align-items:center;gap:8px;min-height:40px;padding:6px 12px 6px 14px;box-sizing:border-box;border-left:2px solid transparent;transition:background .1s}
.dshsm-fileRowNested{padding-left:28px}
.dshsm-fileRow:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dshsm-fileRowChecked{background:color-mix(in srgb,var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary)) 5%,transparent);border-left-color:color-mix(in srgb,var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary)) 55%,transparent)}
.dshsm-fileRowLocked{opacity:.78}
.dshsm-fileRowLocked:hover{background:transparent}
.dshsm-fileLock{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;flex:none;color:var(--dsw-alias-label-tertiary)}
.dshsm-fileIcon{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:7px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-tertiary);flex:none}
.dshsm-fileIcon[data-kind='image']{color:var(--dsw-alias-state-business-primary)}
.dshsm-fileIcon[data-kind='code']{color:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary))}
.dshsm-fileIcon[data-kind='doc']{color:var(--dsw-alias-label-secondary)}
.dshsm-fileMain{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.dshsm-fileName{font-size:12.5px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsm-fileRowLocked .dshsm-fileName{color:var(--dsw-alias-label-secondary)}
.dshsm-fileSub{display:flex;align-items:center;gap:0;min-width:0;font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshsm-fileDir{overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-caption,var(--dsw-alias-label-tertiary))}
.dshsm-fileStatus{flex:none;font-size:11px;line-height:15px;font-weight:500}
.dshsm-fileStatus[data-tone='brand']{color:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary))}
.dshsm-fileStatus[data-tone='warn']{color:var(--dsw-alias-state-warn-primary,var(--dsw-alias-label-secondary))}
.dshsm-fileStatus[data-tone='muted']{color:var(--dsw-alias-label-tertiary)}
.dshsm-fileSize{flex:none;margin-left:6px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;white-space:nowrap}
.dshsm-dialogFooter{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;flex-wrap:wrap}
.dshsm-dialogFooterInfo{display:flex;flex-direction:column;gap:1px;min-width:0}
.dshsm-dialogFooterCount{font-size:12px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary)}
.dshsm-dialogFooterSize{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.dshsm-dialogFooterBtns{display:flex;gap:8px;margin-left:auto}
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
var SETTINGS_SECTION_ID = 'session-manager'

// Services the management view talks to directly when it must switch away
// from a Session before archiving it, so DSH does not tear the current view
// (and, inside Settings, the Settings modal) down to the home page.
var clientContext = null
var workspaceNavigator = null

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

function iconBase(size, children, extra) {
  var s = size || 16
  var props = Object.assign({
    viewBox: '0 0 24 24', width: s, height: s, fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
  }, extra || {})
  return h('svg', props, children)
}

/** Stacked conversation glyph used for the panel entry and the page hero. */
function SessionsGlyph(props) {
  var size = props && props.size ? props.size : 16
  return iconBase(size, [
    h('path', { key: 'bubble', d: 'M4.2 8A3.8 3.8 0 0 1 8 4.2h8A3.8 3.8 0 0 1 19.8 8v5A3.8 3.8 0 0 1 16 16.8h-5.6l-4.6 3.7v-4.2A3.8 3.8 0 0 1 4.2 13z' }),
    h('path', { key: 'l1', d: 'M8.4 8.6h7.2' }),
    h('path', { key: 'l2', d: 'M8.4 12.2h4.8' }),
  ])
}

function FolderGlyph(props) {
  return iconBase(props && props.size ? props.size : 15, [
    h('path', { key: 'f', d: 'M3.5 7.2A2.2 2.2 0 0 1 5.7 5h4l1.7 2h7a2.1 2.1 0 0 1 2.1 2.1v7.7a2.2 2.2 0 0 1-2.2 2.2H5.7a2.2 2.2 0 0 1-2.2-2.2z' }),
    h('path', { key: 'l', d: 'M3.8 10.2h16.4' }),
  ])
}

function ChatGlyph(props) {
  return iconBase(props && props.size ? props.size : 15, [
    h('path', { key: 'c', d: 'M4 8.4A3.4 3.4 0 0 1 7.4 5h9.2A3.4 3.4 0 0 1 20 8.4v4.9a3.4 3.4 0 0 1-3.4 3.4h-5.2L7 20v-3.4A3.4 3.4 0 0 1 4 13.3z' }),
  ])
}

function ArchiveGlyph(props) {
  return iconBase(props && props.size ? props.size : 15, [
    h('rect', { key: 'r', x: 3.5, y: 4.5, width: 17, height: 4.2, rx: 1.4 }),
    h('path', { key: 'b', d: 'M5.2 8.7v8.1a2.2 2.2 0 0 0 2.2 2.2h9.2a2.2 2.2 0 0 0 2.2-2.2V8.7' }),
    h('path', { key: 'l', d: 'M9.5 12.8h5' }),
  ])
}

function SearchGlyph(props) {
  return iconBase(props && props.size ? props.size : 14, [
    h('circle', { key: 'c', cx: 10.8, cy: 10.8, r: 6.3 }),
    h('path', { key: 'l', d: 'M15.5 15.5L20 20' }),
  ])
}

function RefreshGlyph(props) {
  return iconBase(props && props.size ? props.size : 13, [
    h('path', { key: 'a', d: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3' }),
    h('path', { key: 'b', d: 'M19.5 4.5v4.2h-4.2' }),
  ])
}

function RestoreGlyph(props) {
  return iconBase(props && props.size ? props.size : 14, [
    h('path', { key: 'a', d: 'M4.8 12a7.2 7.2 0 1 0 2.1-5.1' }),
    h('path', { key: 'b', d: 'M4.8 4.8v4h4' }),
  ])
}

function InboxGlyph(props) {
  return iconBase(props && props.size ? props.size : 22, [
    h('path', { key: 'a', d: 'M4 13.5l2.4-7A2 2 0 0 1 8.3 5h7.4a2 2 0 0 1 1.9 1.5l2.4 7' }),
    h('path', { key: 'b', d: 'M4 13.5h4.3l1.2 2.3h5l1.2-2.3H20v4A2 2 0 0 1 18 19.5H6A2 2 0 0 1 4 17.5z' }),
  ])
}

function LockGlyph(props) {
  return iconBase(props && props.size ? props.size : 12, [
    h('rect', { key: 'b', x: 5, y: 10.5, width: 14, height: 9.5, rx: 2.2 }),
    h('path', { key: 's', d: 'M8.3 10.5V8a3.7 3.7 0 0 1 7.4 0v2.5' }),
  ])
}

function ChevronGlyph(props) {
  return iconBase(props && props.size ? props.size : 14, [
    h('path', { key: 'c', d: 'M9 6l6 6-6 6' }),
  ], { strokeWidth: 1.9 })
}

function fileKind(name) {
  var base = String(name || '').toLowerCase()
  if (base.indexOf('.') === -1) return 'data'
  var ext = base.slice(base.lastIndexOf('.') + 1)
  if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp' || ext === 'gif' || ext === 'bmp' || ext === 'svg' || ext === 'ico' || ext === 'avif') return 'image'
  if (ext === 'js' || ext === 'mjs' || ext === 'cjs' || ext === 'ts' || ext === 'tsx' || ext === 'jsx' || ext === 'json' || ext === 'html' || ext === 'htm' || ext === 'css' || ext === 'scss') return 'code'
  if (ext === 'md' || ext === 'txt' || ext === 'log' || ext === 'csv' || ext === 'yml' || ext === 'yaml' || ext === 'xml') return 'doc'
  if (ext === 'db' || ext === 'dat' || ext === 'bin' || ext === 'cache' || ext === 'localstorage' || ext === 'pma' || ext === 'ldb') return 'data'
  return 'file'
}

function FileGlyph(props) {
  var size = props && props.size ? props.size : 14
  var kind = fileKind(props && props.name)
  if (kind === 'image') {
    return iconBase(size, [
      h('rect', { key: 'r', x: 3.5, y: 4.5, width: 17, height: 15, rx: 3 }),
      h('circle', { key: 'c', cx: 8.5, cy: 9.5, r: 1.4 }),
      h('path', { key: 'm', d: 'M4.5 17l4.8-4.2 3.2 2.7 3-2.5 4 3.7' }),
    ])
  }
  if (kind === 'code') {
    return iconBase(size, [
      h('path', { key: 'a', d: 'M8.5 7.8L4.5 12l4 4.2' }),
      h('path', { key: 'b', d: 'M15.5 7.8l4 4.2-4 4.2' }),
      h('path', { key: 'c', d: 'M13.3 6.6l-2.6 10.8' }),
    ])
  }
  if (kind === 'doc') {
    return iconBase(size, [
      h('path', { key: 'a', d: 'M6.2 3.5h7.2l4.4 4.4v12.6H6.2z' }),
      h('path', { key: 'b', d: 'M13.4 3.5v4.4h4.4' }),
      h('path', { key: 'c', d: 'M9 12.2h6M9 15.6h4.4' }),
    ])
  }
  if (kind === 'data') {
    return iconBase(size, [
      h('ellipse', { key: 'a', cx: 12, cy: 6.3, rx: 7.2, ry: 2.7 }),
      h('path', { key: 'b', d: 'M4.8 6.3v5.5c0 1.5 3.2 2.7 7.2 2.7s7.2-1.2 7.2-2.7V6.3' }),
      h('path', { key: 'c', d: 'M4.8 11.8v5.6c0 1.5 3.2 2.7 7.2 2.7s7.2-1.2 7.2-2.7v-5.6' }),
    ])
  }
  return iconBase(size, [
    h('path', { key: 'a', d: 'M6.2 3.5h7.2l4.4 4.4v12.6H6.2z' }),
    h('path', { key: 'b', d: 'M13.4 3.5v4.4h4.4' }),
  ])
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
  if (file.source === 'log') return '日志推断 · 待确认'
  if (file.source === 'scan') return '时间窗推断 · 待确认'
  return '待确认'
}

function fileBucket(file) {
  if (file.locked === true) return 'kept'
  if (file.source === 'journal' && file.selected === true) return 'confirmed'
  return 'inferred'
}

function fileBucketTone(file) {
  var bucket = fileBucket(file)
  return bucket === 'confirmed' ? 'brand' : bucket === 'kept' ? 'muted' : 'warn'
}

function groupBucket(files) {
  var first = null
  for (var i = 0; i < files.length; i++) {
    var bucket = fileBucket(files[i])
    if (first === null) first = bucket
    else if (bucket !== first) return 'mixed'
  }
  return first || 'mixed'
}

function bucketLabel(bucket) {
  if (bucket === 'confirmed') return '已确认新建'
  if (bucket === 'inferred') return '待确认推断'
  if (bucket === 'kept') return '已保留'
  return '混合'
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
  var filterState = React.useState('all')
  var filter = filterState[0]
  var setFilter = filterState[1]
  var single = entries.length === 1

  var totals = { files: 0, bytes: 0, confirmed: 0, inferred: 0, kept: 0, selected: 0, selectedBytes: 0 }
  entries.forEach(function (entry) {
    var files = entry.workspaceFiles || []
    var chosen = selection[entry.id] || {}
    files.forEach(function (file) {
      totals.files += 1
      var size = typeof file.size === 'number' && isFinite(file.size) ? file.size : 0
      totals.bytes += size
      totals[fileBucket(file)] += 1
      if (chosen[file.path]) { totals.selected += 1; totals.selectedBytes += size }
    })
  })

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

  function toggleGroup(entryId, files, checked) {
    setSelection(function (prev) {
      var next = Object.assign({}, prev)
      next[entryId] = Object.assign({}, prev[entryId] || {})
      files.forEach(function (file) {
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

  function matchesFilter(file) {
    return filter === 'all' || fileBucket(file) === filter
  }

  function renderFileRow(entry, file, group) {
    var locked = file.locked === true
    var checked = Boolean(selection[entry.id] && selection[entry.id][file.path])
    var bucket = fileBucket(file)
    var status = locked ? (file.note || '已保留') : fileStatusLabel(file)
    var displayPath = group ? fileGroupDisplayPath(file.path, group.key) : file.path
    var slash = displayPath.lastIndexOf('/')
    var prefix = slash >= 0 ? displayPath.slice(0, slash + 1) : ''
    var name = slash >= 0 ? displayPath.slice(slash + 1) : displayPath
    var sizeText = typeof file.size === 'number' ? (file.size === 0 ? '空文件' : formatBytes(file.size)) : ''
    var rowClass = 'dshsm-fileRow' + (group ? ' dshsm-fileRowNested' : '') + (locked ? ' dshsm-fileRowLocked' : '') + (checked ? ' dshsm-fileRowChecked' : '')
    return h('div', {
      key: entry.id + ':' + file.path,
      className: rowClass,
      'data-locked': locked ? 'true' : undefined,
      'data-bucket': bucket,
    },
      locked
        ? span({ className: 'dshsm-fileLock', title: status }, LockGlyph({ size: 12 }))
        : h('input', {
            type: 'checkbox', className: 'dshsm-fileCheck', checked: checked, disabled: props.busy,
            'aria-label': '选择文件 ' + file.path,
            onChange: function (event) { toggle(entry.id, file.path, event.target.checked) },
          }),
      span({ className: 'dshsm-fileIcon', 'data-kind': fileKind(name) }, FileGlyph({ name: name, size: 14 })),
      div({ className: 'dshsm-fileMain' },
        span({ className: 'dshsm-fileName', title: file.path }, name),
        span({ className: 'dshsm-fileSub' },
          prefix ? span({ className: 'dshsm-fileDir', title: displayPath }, prefix) : null,
          prefix && status ? ' · ' : null,
          status ? span({ className: 'dshsm-fileStatus', 'data-tone': fileBucketTone(file) }, status) : null,
        ),
      ),
      span({ className: 'dshsm-fileSize' }, sizeText),
    )
  }

  var listItems = []
  entries.forEach(function (entry) {
    var files = entry.workspaceFiles || []
    if (!single) listItems.push(h('div', { key: 'title-' + entry.id, className: 'dshsm-purgeEntryTitle' }, entry.title || entry.id))
    if (files.length === 0) {
      listItems.push(p({ key: 'none-' + entry.id, className: 'dshsm-purgeHint' }, '没有可清理的工作区文件。'))
      return
    }
    var groups = groupFilesByDirectory(files)
    var renderedGroups = 0
    groups.forEach(function (group) {
      var visibleFiles = group.files.filter(matchesFilter)
      if (visibleFiles.length === 0) return
      renderedGroups += 1
      if (group.files.length === 1) {
        listItems.push(renderFileRow(entry, group.files[0], null))
        return
      }
      var unlocked = visibleFiles.filter(function (file) { return file.locked !== true })
      var selectedInGroup = 0
      var bytes = 0
      visibleFiles.forEach(function (file) {
        if (selection[entry.id] && selection[entry.id][file.path]) selectedInGroup += 1
        if (typeof file.size === 'number' && isFinite(file.size)) bytes += file.size
      })
      var allSelected = unlocked.length > 0 && unlocked.every(function (file) {
        return Boolean(selection[entry.id] && selection[entry.id][file.path])
      })
      var someSelected = unlocked.length > 0 && !allSelected && unlocked.some(function (file) {
        return Boolean(selection[entry.id] && selection[entry.id][file.path])
      })
      var expanded = groupIsExpanded(entry.id, group, expandedGroups)
      var meta = visibleFiles.length + ' 个文件' + (bytes > 0 ? ' · ' + formatBytes(bytes) : '')
      if (selectedInGroup > 0) meta += ' · 已选 ' + selectedInGroup
      var bucket = groupBucket(visibleFiles)
      var tag = bucketLabel(bucket)
      var rows = expanded ? visibleFiles.map(function (file) { return renderFileRow(entry, file, group) }) : null
      listItems.push(h('div', {
        key: 'group-' + entry.id + ':' + group.key,
        className: 'dshsm-fileGroup' + (allSelected ? ' dshsm-fileGroupSelected' : '') + (someSelected ? ' dshsm-fileGroupPartial' : ''),
        'data-bucket': bucket,
      },
        h('div', { className: 'dshsm-fileGroupHead' },
          h('label', { className: 'dshsm-fileGroupCheck' },
            unlocked.length === 0
              ? span({ className: 'dshsm-fileGroupLock', title: tag }, LockGlyph({ size: 12 }))
              : h('input', {
                  type: 'checkbox', checked: allSelected, disabled: props.busy,
                  ref: function (el) { if (el) el.indeterminate = someSelected },
                  'aria-label': '选择目录 ' + group.label,
                  'aria-checked': someSelected ? 'mixed' : (allSelected ? 'true' : 'false'),
                  onChange: function (event) { toggleGroup(entry.id, unlocked, event.target.checked) },
                }),
            span({ className: 'dshsm-fileGroupFolder' }, FolderGlyph({ size: 15 })),
            div({ className: 'dshsm-fileGroupText' },
              span({ className: 'dshsm-fileGroupName', title: group.label }, group.label),
              span({ className: 'dshsm-fileGroupMeta' }, meta),
            ),
          ),
          h('div', { className: 'dshsm-fileGroupRight' },
            span({ className: 'dshsm-fileGroupTag', 'data-tone': bucket === 'confirmed' ? 'brand' : bucket === 'kept' ? 'muted' : bucket === 'mixed' ? 'mixed' : 'warn' }, tag),
            h('button', {
              type: 'button', className: 'dshsm-chevronBtn', disabled: props.busy,
              'aria-expanded': expanded, 'aria-label': (expanded ? '收起 ' : '展开 ') + group.label,
              'data-open': expanded ? 'true' : undefined,
              onClick: function () { toggleGroupExpanded(entry.id, group) },
            }, ChevronGlyph({ size: 14 })),
          ),
        ),
        rows ? div({ className: 'dshsm-fileGroupBody' }, rows) : null,
      ))
    })
    if (renderedGroups === 0) {
      listItems.push(p({ key: 'nomatch-' + entry.id, className: 'dshsm-purgeHint' }, '当前筛选条件下没有文件。'))
    }
  })

  var filterDefs = [
    { id: 'all', label: '全部', count: totals.files },
    { id: 'confirmed', label: '已确认', count: totals.confirmed },
    { id: 'inferred', label: '待确认', count: totals.inferred },
    { id: 'kept', label: '已保留', count: totals.kept },
  ]
  var filters = totals.files === 0 ? null : div({ className: 'dshsm-purgeFilters', role: 'tablist', 'aria-label': '筛选工作区文件' },
    filterDefs.map(function (def) {
      return h('button', {
        key: def.id, type: 'button', role: 'tab', className: 'dshsm-filterChip', 'data-filter': def.id,
        'aria-selected': filter === def.id, 'data-active': filter === def.id ? 'true' : undefined,
        onClick: function () { setFilter(def.id) },
      }, def.label, span({ className: 'dshsm-filterCount' }, String(def.count)))
    }),
  )

  var title = single ? '永久删除会话' : '清空回收站'
  var description = single
    ? '确定永久删除会话“' + (entries[0].title || entries[0].id) + '”吗？此操作不可恢复。'
    : '确定永久清空回收站中的 ' + entries.length + ' 个会话吗？此操作不可恢复。'
  var meterPercent = totals.files > 0 ? Math.round((totals.selected / totals.files) * 100) : 0

  var footer = div({ className: 'dshsm-dialogFooter' },
    div({ className: 'dshsm-dialogFooterInfo' },
      span({ className: 'dshsm-dialogFooterCount' }, '已选 ' + totals.selected + ' 个文件'),
      span({ className: 'dshsm-dialogFooterSize' }, totals.selectedBytes > 0 ? '预计释放 ' + formatBytes(totals.selectedBytes) : ''),
    ),
    div({ className: 'dshsm-dialogFooterBtns' },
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
  )

  return h(Modal, {
    open: true,
    onClose: props.onCancel,
    title: title,
    closeLabel: '关闭',
    description: description,
    className: 'dshsm-dialog dshsm-trashDialog',
    footer: footer,
  },
    div({ className: 'dshsm-modalBody' },
      p({ className: 'dshsm-purgeIntro' }, '将同时移除 DSH 本地数据：会话目录、项目缓存记录、仅该会话使用的附件，以及可重建的请求图片缓存。'),
      totals.files > 0 ? div({ className: 'dshsm-purgeSummary' },
        div({ className: 'dshsm-purgeSummaryTop' },
          div({ className: 'dshsm-purgeSummaryMain' },
            span({ className: 'dshsm-purgeSummaryLabel' }, '将清理'),
            span({ className: 'dshsm-purgeSummaryValue' }, totals.selected + ' 个文件'),
            span({ className: 'dshsm-purgeSummarySize' }, totals.selectedBytes > 0 ? formatBytes(totals.selectedBytes) : '0 B'),
          ),
          div({ className: 'dshsm-purgeActions' },
            h(Button, { variant: 'outline', size: 'sm', className: 'dshsm-linkBtn', disabled: props.busy, onClick: function () { selectAllUnlocked(true) } }, '全选可清理项'),
            h(Button, { variant: 'outline', size: 'sm', className: 'dshsm-linkBtn', disabled: props.busy, onClick: function () { selectAllUnlocked(false) } }, '取消全选'),
          ),
        ),
        div({ className: 'dshsm-purgeMeter' }, span({ className: 'dshsm-purgeMeterFill', style: { width: meterPercent + '%' } })),
        div({ className: 'dshsm-purgeStats' },
          span({ className: 'dshsm-statPill', 'data-tone': 'brand' }, span({ className: 'dshsm-statDot' }), '已确认新建 ' + totals.confirmed),
          span({ className: 'dshsm-statPill', 'data-tone': 'warn' }, span({ className: 'dshsm-statDot' }), '待确认推断 ' + totals.inferred),
          span({ className: 'dshsm-statPill', 'data-tone': 'muted' }, span({ className: 'dshsm-statDot' }), '已保留 ' + totals.kept),
        ),
      ) : null,
      filters,
      div({ className: 'dshsm-checkList' }, listItems),
      p({ className: 'dshsm-purgeHint' }, '按目录分组；勾选目录即选中其中全部可清理文件（已保留的除外）。未勾选的文件会保留；推断类文件默认不勾选，请核对后再选。'),
      props.error ? p({ className: 'dshsm-error', role: 'alert' }, props.error) : null,
    ),
  )
}
/** Recycle bin panel shown inside the Session Management settings section. */
function TrashPanel(props) {
  var onChanged = props && props.onChanged ? props.onChanged : function () {}
  var stateHook = React.useState({
    loading: true, items: [], error: null, actionError: null, busy: false, preview: null, previewError: null,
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
        var json = out.json
        var results = json && Array.isArray(json.results) ? json.results : null
        if (!out.res || out.res.ok === false || results === null) {
          var error = new Error(json && json.error ? String(json.error) : '永久删除失败，请重试')
          error.userFacing = Boolean(json && json.error)
          throw error
        }
        var failed = results.filter(function (result) { return result.ok !== true })
        var skipped = []
        results.forEach(function (result) {
          ;(result.skippedFiles || []).forEach(function (file) { skipped.push(result.id + '：' + file.path + (file.reason ? '（' + file.reason + '）' : '')) })
        })
        var notes = []
        if (failed.length) notes.push('部分会话未能永久删除：' + failed.map(function (result) { return result.id + (result.error ? '（' + result.error + '）' : '') }).join('；'))
        if (skipped.length) notes.push('有 ' + skipped.length + ' 个工作区文件未删除：' + skipped.slice(0, 3).join('；') + (skipped.length > 3 ? '…' : ''))
        var message = notes.length ? notes.join('；') : null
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
      span({ className: 'dshsm-rowGlyph' }, TrashIcon({ size: 14 })),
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
        span({ className: 'dshsm-cardIcon' }, FolderGlyph({ size: 15 })),
        div({ className: 'dshsm-cardIdentity' },
          span({ className: 'dshsm-cardName', title: group.title }, group.title),
          group.path ? span({ className: 'dshsm-cardPath', title: group.path }, group.path) : null,
        ),
        span({ className: 'dshsm-cardCount' }, group.items.length + ' 个会话'),
      ),
      div({ className: 'dshsm-rows' }, group.items.map(renderItem)),
    )
  })

  var totalBytes = 0
  s.items.forEach(function (item) { if (typeof item.sizeBytes === 'number' && isFinite(item.sizeBytes)) totalBytes += item.sizeBytes })
  var subtitle = totalBytes > 0 ? ['共占用 ' + formatBytes(totalBytes), '不会自动清理'] : ['不会自动清理']

  return div({ className: 'dshsm-trashPanel' },
    div({ className: 'dshsm-trashHead' },
      div({ className: 'dshsm-trashSummary' },
        span({ className: 'dshsm-trashCount' }, s.loading ? '加载中…' : (s.items.length + ' 个已删除会话')),
        span({ className: 'dshsm-trashSub' }, subtitle.join(' · ')),
      ),
      div({ className: 'dshsm-trashTools' },
        h(Button, {
          variant: 'outline', size: 'sm', className: 'dshsm-danger',
          disabled: s.busy || s.items.length === 0, onClick: openPreviewAll,
        }, '清空回收站'),
      ),
    ),
    s.actionError ? p({ className: 'dshsm-notice', 'data-tone': 'error', role: 'alert' }, s.actionError) : null,
    s.error ? p({ className: 'dshsm-notice', 'data-tone': 'error', role: 'alert' }, s.error) : null,
    s.loading
      ? p({ className: 'dshsm-loading' }, '加载中…')
      : (s.items.length === 0
        ? div({ className: 'dshsm-emptyState' },
            span({ className: 'dshsm-emptyIcon' }, InboxGlyph({ size: 22 })),
            p({ className: 'dshsm-emptyTitle' }, '回收站是空的'),
            p({ className: 'dshsm-emptyText' }, '删除的会话会先来到这里。可以随时还原，或手动永久删除。'),
          )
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

/**
 * Session management view. `mode: 'page'` renders as the standalone main
 * panel selected from the sidebar; without it the same body is mounted in
 * Settings as the `会话管理` section.
 */
function SessionManagerSection() {
  var state = React.useState({
    groups: [], loading: true, error: null, notice: null,
    tab: 'active', confirm: undefined, busy: false, query: '', trashCount: null,
  })
  var s = state[0]
  var set = state[1]

  function setTab(tab) {
    set(function (prev) { return Object.assign({}, prev, { tab: tab, notice: null, error: null }) })
  }

  function refresh() {
    set(function (prev) { return Object.assign({}, prev, { loading: true, error: null }) })
    return Promise.all([
      getJson('/session-manager/api/list'),
      getJson('/session-manager/api/trash').catch(function () { return null }),
    ])
      .then(function (results) {
        var listJson = results[0]
        var trashJson = results[1]
        var trashItems = trashJson && trashJson.data && Array.isArray(trashJson.data.items) ? trashJson.data.items : null
        set(function (prev) {
          return Object.assign({}, prev, {
            groups: (listJson && listJson.data) || [],
            trashCount: trashItems ? trashItems.length : prev.trashCount,
            loading: false,
          })
        })
      })
      .catch(function (e) {
        set(function (prev) { return Object.assign({}, prev, { error: e && e.message ? String(e.message) : String(e), loading: false }) })
      })
  }

  function commit(path, body) {
    set(function (prev) { return Object.assign({}, prev, { busy: true, error: null, notice: null }) })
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
  }, [])

  function archive(session, workspaceId) {
    var targetId = session && session.id
    if (typeof targetId !== 'string' || targetId === '') return Promise.resolve()
    if (currentMainSessionId() === targetId) {
      if (!workspaceNavigator || typeof workspaceNavigator.openSession !== 'function') {
        set(function (prev) {
          return Object.assign({}, prev, { notice: '当前正在查看这个会话，无法在不退出设置页的情况下归档。请先切换到其他会话后再试。' })
        })
        return Promise.resolve()
      }
      var fallback = fallbackSessionFor(targetId, workspaceId, s.groups)
      if (!fallback) {
        set(function (prev) {
          return Object.assign({}, prev, { notice: '当前正在查看的是唯一未归档的会话。归档它会退出当前页面；请先新建或切换到其他会话后再归档。' })
        })
        return Promise.resolve()
      }
      try {
        // Hold the main view with another Session first. DSH clears the view
        // of whichever Session is archived; that clearing would dismiss the
        // Settings modal (and its onboarding transition) underneath us.
        workspaceNavigator.openSession(fallback)
      } catch (e) {
        set(function (prev) {
          return Object.assign({}, prev, { notice: '切换会话失败，未执行归档：' + (e && e.message ? e.message : String(e)) })
        })
        return Promise.resolve()
      }
    }
    return commit('/session-manager/api/archive', { sessionId: targetId, archived: true })
  }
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

  function updateQuery(event) {
    var value = event && event.target ? event.target.value : ''
    set(function (prev) { return Object.assign({}, prev, { query: String(value) }) })
  }

  function renderRow(x, isArchived, workspaceId) {
    var created = x.createdAt ? formatDateTime(x.createdAt) : ''
    var meta = (isArchived ? '已归档' : '未归档') + (created ? ' · 创建于 ' + created : '')
    return div({ key: x.id, className: 'dshsm-row' },
      span({ className: 'dshsm-rowGlyph' }, isArchived ? ArchiveGlyph({ size: 14 }) : ChatGlyph({ size: 14 })),
      div({ className: 'dshsm-rowMain' },
        span({ className: 'dshsm-rowTitle', title: x.id }, titleOf(x)),
        span({ className: 'dshsm-rowMeta' }, meta),
      ),
      div({ className: 'dshsm-rowActions' },
        isArchived
          ? h(Button, { variant: 'outline', size: 'sm', disabled: s.busy, onClick: function () { unarchive(x.id) } }, '取消归档')
          : h(Button, { variant: 'outline', size: 'sm', disabled: s.busy, onClick: function () { archive(x, workspaceId) } }, '归档'),
        isArchived
          ? h(Button, { variant: 'outline', size: 'sm', className: 'dshsm-danger', disabled: s.busy, onClick: function () { requestDelete(x) } }, '删除')
          : null,
      ),
    )
  }

  function renderCard(g, isArchived) {
    return div({ key: g.workspaceId, className: 'dshsm-card' },
      div({ className: 'dshsm-cardHead' },
        span({ className: 'dshsm-cardIcon' }, FolderGlyph({ size: 15 })),
        div({ className: 'dshsm-cardIdentity' },
          span({ className: 'dshsm-cardName', title: g.title }, g.title),
          g.path ? span({ className: 'dshsm-cardPath', title: g.path }, g.path) : null,
        ),
        span({ className: 'dshsm-cardCount' }, g.sessions.length + ' 个会话'),
      ),
      div({ className: 'dshsm-rows' }, g.sessions.map(function (x) { return renderRow(x, isArchived, g.workspaceId) })),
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

  var allGroups = Array.isArray(s.groups) ? s.groups : []
  var activeCount = 0
  var archivedCount = 0
  allGroups.forEach(function (g) {
    ;(g.sessions || []).forEach(function (x) { if (x.archived) archivedCount += 1; else activeCount += 1 })
  })
  var query = String(s.query || '').trim().toLowerCase()
  var isArchived = s.tab === 'archived'
  var visibleGroups = allGroups
    .map(function (g) {
      return {
        workspaceId: g.workspaceId,
        path: g.path,
        title: g.title,
        sessions: (g.sessions || []).filter(function (x) {
          if (isArchived ? !x.archived : x.archived) return false
          if (query === '') return true
          var haystack = [titleOf(x), String(x.id), String(g.title || ''), String(g.path || '')].join(' ').toLowerCase()
          return haystack.indexOf(query) !== -1
        }),
      }
    })
    .filter(function (g) { return g.sessions.length > 0 })
  var visibleCount = 0
  visibleGroups.forEach(function (g) { visibleCount += g.sessions.length })

  var tabDefs = [
    { id: 'active', label: '未归档', icon: ChatGlyph, count: activeCount },
    { id: 'archived', label: '归档', icon: ArchiveGlyph, count: archivedCount },
    { id: 'trash', label: '回收站', icon: TrashIcon, count: typeof s.trashCount === 'number' ? s.trashCount : null },
  ]
  var tabs = tabDefs.map(function (tab) {
    return h('button', {
      key: tab.id,
      type: 'button', role: 'tab', className: 'dshsm-tab', 'data-tab': tab.id,
      'aria-selected': s.tab === tab.id, 'data-active': s.tab === tab.id ? 'true' : undefined,
      onClick: function () { setTab(tab.id) },
    },
      span({ className: 'dshsm-tabIcon' }, tab.icon({ size: 14 })),
      span({ className: 'dshsm-tabLabel' }, tab.label),
      tab.count === null ? null : span({ className: 'dshsm-tabCount' }, String(tab.count)),
    )
  })

  var toolbar = s.tab === 'trash'
    ? null
    : div({ className: 'dshsm-toolbar' },
        div({ className: 'dshsm-search' },
          SearchGlyph({ size: 14 }),
          h('input', {
            type: 'search', className: 'dshsm-searchInput',
            placeholder: isArchived ? '搜索归档会话…' : '搜索未归档会话…',
            'aria-label': '搜索会话', value: s.query || '', onChange: updateQuery,
          }),
        ),
        span({ className: 'dshsm-toolbarHint' }, s.loading ? '加载中…' : ('显示 ' + visibleCount + ' 个会话')),
      )

  var content
  if (s.tab === 'trash') {
    content = h(TrashPanel, { onChanged: refresh })
  } else if (s.loading) {
    content = p({ className: 'dshsm-loading' }, '加载中…')
  } else if (visibleGroups.length === 0) {
    content = div({ className: 'dshsm-emptyState' },
      span({ className: 'dshsm-emptyIcon' }, isArchived ? ArchiveGlyph({ size: 22 }) : ChatGlyph({ size: 22 })),
      p({ className: 'dshsm-emptyTitle' }, query !== '' ? '没有匹配的会话' : (isArchived ? '还没有归档的会话' : '还没有未归档的会话')),
      p({ className: 'dshsm-emptyText' }, query !== '' ? '换一个关键词试试，或清空搜索框查看全部会话。' : (isArchived ? '归档后的会话会收在这里，随时可以取消归档或删除。' : '新建会话后，它会出现在这里，并按工作区分组。')),
    )
  } else {
    content = div({ className: 'dshsm-cards' }, visibleGroups.map(function (g) { return renderCard(g, isArchived) }))
  }

  var hero = div({ className: 'dshsm-hero' },
    div({ className: 'dshsm-heroMain' },
      span({ className: 'dshsm-heroIcon' }, SessionsGlyph({ size: 18 })),
      div({ className: 'dshsm-titleBlock' },
        p({ className: 'dshsm-eyebrow' }, '设置'),
        h('h2', { className: 'dshsm-heading' }, '会话管理'),
        p({ className: 'dshsm-intro' }, '按工作区整理会话：归档不再需要的对话，或把想清理的会话先移入回收站。'),
      ),
    ),
  )

  return div({ className: 'dshsm-section', 'data-mode': 'settings' },
    div({ className: 'dshsm-pageInner' },
      hero,
      div({ className: 'dshsm-tabs', role: 'tablist', 'aria-label': '会话分类' }, tabs),
      toolbar,
      s.notice ? p({ className: 'dshsm-notice', 'data-tone': 'error', role: 'alert' }, s.notice) : null,
      s.error ? p({ className: 'dshsm-notice', 'data-tone': 'error', role: 'alert' }, s.error) : null,
      content,
      renderConfirm(),
    ),
  )
}

function SessionManagerSectionIcon(props) {
  var size = props && typeof props.size === 'number' ? props.size : 16
  return SessionsGlyph({ size: size })
}

/** Workspace header action: opens Settings directly on the Session Management section. */
function WorkspaceSessionManagerButton() {
  return h('button', {
    type: 'button',
    className: 'dshsm-headerAction',
    'aria-label': '会话管理',
    title: '会话管理',
    'data-dsh-session-manager': 'header-manage',
    onClick: function () { openSessionManagerSettings() },
  }, SessionsGlyph({ size: 16 }))
}

// Services for the Settings section and the sidebar actions that manage
// archived Sessions without leaving the current page.
var inject = ['slots', 'sessions', 'uiWorkspace']

function apply(ctx) {
  clientContext = ctx
  sessionsService = ctx.sessions || null
  workspaceNavigator = ctx.uiWorkspace || null
  if (typeof ctx.get === 'function') {
    try { if (!workspaceNavigator) workspaceNavigator = ctx.get('uiWorkspace') || null } catch (e) { /* optional service */ }
  }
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

  ctx.slots.inject('settings.section.icon', () => ctx.slots.register(
    {
      name: 'settings.section.icon',
      id: 'session-manager',
    },
    SessionManagerSectionIcon,
  ))

  // Entry point: a button in the Workspace header that opens Settings
  // directly on the Session Management section.
  ctx.slots.inject('sidebar.workspaces.header.action', () => ctx.slots.register(
    {
      name: 'sidebar.workspaces.header.action',
      id: 'session-manager.open',
      order: 100,
      label: function () { return '会话管理' },
    },
    WorkspaceSessionManagerButton,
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

  ctx.effect(() => installArchivedSearchDeleteActions(), 'dsh-session-manager: archived search delete action')
}

module.exports = { apply: apply, inject: inject }

return module.exports; } });
