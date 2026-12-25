import {
  PANEL_ACTION_REQUEST_TYPE,
  PANEL_ACTION_RESULT_TYPE,
  PANEL_CLOSE_TYPE,
  PANEL_OPEN_LINK_TYPE,
  PANEL_PING_TYPE,
  PANEL_PONG_TYPE,
  PANEL_PUSH_TYPE
} from './plugin-panel-session-wire'

/**
 * Host-generated shell wrapped around plugin panel HTML before it is handed
 * to the sandboxed iframe. The shell's job is to make the CSP parse BEFORE
 * any plugin content does: an opaque-origin sandboxed iframe without a CSP
 * can still fetch() CORS-permissive endpoints and beacon data out via <img>.
 *
 * Prepending works because (a) a CSP <meta> applies from the moment it
 * parses and cannot be un-applied by later markup or DOM removal, and (b) a
 * second CSP meta from the plugin can only intersect (tighten), never loosen.
 * The plugin document merges into the shell's open <head>/<html>, so design
 * tokens defined here are visible to plugin CSS as ordinary custom
 * properties.
 *
 * Electron-free string builder: desktop main and headless serve both wrap
 * panel HTML through this one function.
 */

export const PLUGIN_PANEL_CSP =
  "default-src 'none'; connect-src 'none'; script-src 'unsafe-inline'; " +
  "style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"

/** The client supplies its language and theme before mounting the document. */
export const PANEL_SHELL_LANGUAGE_PLACEHOLDER = '__QUIRKY_PANEL_LANGUAGE__'
export const PANEL_SHELL_TOKENS_PLACEHOLDER = '/*__QUIRKY_PANEL_TOKENS__*/'
export const PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER = '__QUIRKY_COLOR_SCHEME__'

/** Curated design-token subset injected into panel documents. Deliberately
 *  NOT all of main.css (~257 custom properties): freezing every token as
 *  public API would lock future refactors. Grow additively; renaming or
 *  dropping an entry here is a plugin-facing breaking change. */
export const PANEL_DESIGN_TOKEN_ALLOWLIST = [
  '--background',
  '--foreground',
  '--card',
  '--card-foreground',
  '--popover',
  '--popover-foreground',
  '--primary',
  '--primary-foreground',
  '--secondary',
  '--secondary-foreground',
  '--muted',
  '--muted-foreground',
  '--accent',
  '--accent-foreground',
  '--destructive',
  '--destructive-foreground',
  '--border',
  '--input',
  '--ring',
  '--warning-action',
  '--warning-action-foreground',
  '--radius'
] as const

export function buildPluginPanelShellHtml(
  pluginHtml: string,
  kind: 'plugin' | 'workflow' = 'plugin'
): string {
  const workflow = kind === 'workflow'
  const open = workflow ? 'return null' : 'openLink(url); return null'
  const pushHandlers = workflow
    ? '{ "panel-slot": [] }'
    : '{ "service-event": [], "service-status": [], "publish": [], "panel-command": [], "panel-slot": [], "capture-review": [] }'
  const linkHandler = workflow
    ? ''
    : `
function openLink(raw) {
  try {
    var url = new URL(String(raw), document.baseURI)
    if (url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'file:') {
      window.parent.postMessage({ type: '${PANEL_OPEN_LINK_TYPE}', href: url.href }, '*')
    }
  } catch {}
}`
  // Keys pressed inside the frame never reach the host, so Escape has to be forwarded.
  const closeHandler = workflow
    ? ''
    : `
function requestClose() {
  window.parent.postMessage({ type: '${PANEL_CLOSE_TYPE}' }, '*')
}
window.addEventListener('keydown', function (event) {
  if (event.key !== 'Escape' || event.isComposing) return
  setTimeout(function () { if (!event.defaultPrevented) requestClose() }, 0)
}, true)`
  const pluginMethods = workflow
    ? ''
    : `
  view: function (version, capture, restore) {
    if (!Number.isSafeInteger(version) || version < 1 || typeof capture !== 'function' || typeof restore !== 'function') throw new Error('Invalid panel view')
    panelView = { version: version, capture: capture, restore: restore }
  },
  close: requestClose,
  service: Object.freeze({
    fetch: function (serviceId, path, init) { return call('service.fetch', { serviceId: serviceId, path: path, init: init }) }
  }),
  commands: Object.freeze({
    invoke: function (id, args) { return call('commands.invoke', { id: id, args: args }).then(function (value) { return value && value.result }) }
  }),`
  const viewHandler = workflow
    ? ''
    : `
  if (data.type === 'quirky.view.capture' && event.ports[0]) {
    var port = event.ports[0]
    var view = panelView
    Promise.resolve().then(function () {
      if (view) return view.capture()
    }).then(function (value) {
      var json = view && JSON.stringify({ version: view.version, value: value })
      port.postMessage(json && json.length <= 32768 ? json : null)
    }).catch(function () { port.postMessage(null) }).finally(function () { port.close() })
    return
  }
  if (data.type === 'quirky.view.restore' && panelView && data.version === panelView.version) {
    Promise.resolve().then(function () { return panelView.restore(data.value) }).catch(function () {})
    return
  }`
  return `<!doctype html>
<html class="${PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER}" lang="${PANEL_SHELL_LANGUAGE_PLACEHOLDER}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${PLUGIN_PANEL_CSP}">
<style>:root{${PANEL_SHELL_TOKENS_PLACEHOLDER}}</style>
<style>:where(html.light){color-scheme:light}:where(html.dark){color-scheme:dark}</style>
<script>
'use strict'
// Host policy: plugin panels are documents, never browsing contexts.
if (window.navigation && typeof window.navigation.addEventListener === 'function') {
  window.navigation.addEventListener('navigate', function (event) {
    if (event.cancelable) event.preventDefault()
  })
}
try { Object.defineProperty(window, 'open', { value: function (url) { ${open} }, writable: false, configurable: false }) }
catch { try { window.open = function (url) { ${open} } } catch {} }
// A phone mounts panels outside a secure context, where browsers leave randomUUID out.
if (window.crypto && typeof window.crypto.randomUUID !== 'function') {
  Object.defineProperty(window.crypto, 'randomUUID', { configurable: true, value: function () {
    var bytes = window.crypto.getRandomValues(new Uint8Array(16))
    bytes[6] = (bytes[6] & 15) | 64
    bytes[8] = (bytes[8] & 63) | 128
    var hex = Array.from(bytes, function (byte) { return byte.toString(16).padStart(2, '0') }).join('')
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
  } })
}
${linkHandler}${closeHandler}
window.addEventListener('click', function (event) {
  var node = event.target
  while (node && node !== document) {
    if (node.nodeType === 1 && node.tagName === 'A' && node.hasAttribute('href')) {
      event.preventDefault()
      event.stopImmediatePropagation()
      ${workflow ? '' : "openLink(node.getAttribute('href'))"}
      return
    }
    node = node.parentNode
  }
}, true)
// The frame has no allow-forms, so the browser never fires submit; the shell fires it for the plugin's own handlers.
var submitSeen = false
var implicitSubmitTypes = ['text', 'search', 'url', 'tel', 'email', 'password', 'date', 'month', 'week', 'time', 'datetime-local', 'number']
function isSubmitButton(node) {
  if (!node || node.nodeType !== 1 || !node.form) return false
  if (node.tagName === 'BUTTON') return node.type === 'submit'
  return node.tagName === 'INPUT' && (node.type === 'submit' || node.type === 'image')
}
function submitForm(form, submitter) {
  if (!form.noValidate && !(submitter && submitter.formNoValidate) && !form.reportValidity()) return
  var init = { bubbles: true, cancelable: true, submitter: submitter || null }
  form.dispatchEvent(typeof window.SubmitEvent === 'function' ? new window.SubmitEvent('submit', init) : new window.Event('submit', init))
}
function submitAfterDefault(event, form, submitter) {
  submitSeen = false
  setTimeout(function () {
    if (!event.defaultPrevented && !submitSeen && form.isConnected) submitForm(form, submitter)
  }, 0)
}
try { window.HTMLFormElement.prototype.requestSubmit = function (submitter) { submitForm(this, submitter) } } catch {}
window.addEventListener('submit', function (event) {
  submitSeen = true
  event.preventDefault()
}, true)
window.addEventListener('click', function (event) {
  var target = event.target
  var button = target && typeof target.closest === 'function' ? target.closest('button, input') : null
  if (isSubmitButton(button) && !button.disabled) submitAfterDefault(event, button.form, button)
}, true)
window.addEventListener('keydown', function (event) {
  var field = event.target
  if (event.key !== 'Enter' || event.isComposing || !field || field.tagName !== 'INPUT' || !field.form) return
  if (implicitSubmitTypes.indexOf(field.type) === -1) return
  var elements = Array.prototype.slice.call(field.form.elements)
  if (elements.some(isSubmitButton)) return
  var fields = elements.filter(function (node) { return node.tagName === 'INPUT' && implicitSubmitTypes.indexOf(node.type) !== -1 })
  if (fields.length === 1) submitAfterDefault(event, field.form, null)
}, true)
var pendingCalls = {}
var pushHandlers = ${pushHandlers}
${workflow ? '' : 'var panelView = null'}
var callCounter = 0
function call(action, params) {
  ${workflow ? "if (action !== 'workflow.ready' && action !== 'workflow.resize' && action !== 'workflow.update' && action !== 'workflow.act') return Promise.reject(new Error('Unknown workflow panel action'))" : ''}
  return new Promise(function (resolve, reject) {
    var requestId = 'q' + (++callCounter) + '-' + Math.random().toString(36).slice(2)
    pendingCalls[requestId] = { resolve: resolve, reject: reject }
    window.parent.postMessage({ type: '${PANEL_ACTION_REQUEST_TYPE}', requestId: requestId, action: action, params: params }, '*')
  })
}
window.quirky = Object.freeze({
  call: call,${pluginMethods}
  on: function (kind, handler) {
    var handlers = Object.hasOwn(pushHandlers, kind) && pushHandlers[kind]
    if (!handlers || typeof handler !== 'function') return function () {}
    handlers.push(handler)
    return function () {
      var index = handlers.indexOf(handler)
      if (index !== -1) handlers.splice(index, 1)
    }
  }
})
window.addEventListener('message', function (event) {
  var data = event.data
  if (event.source !== window.parent || !data) return
  ${viewHandler}
  if (data.type === '${PANEL_PING_TYPE}') {
    window.parent.postMessage({ type: '${PANEL_PONG_TYPE}', pingId: data.pingId }, '*')
  } else if (data.type === '${PANEL_ACTION_RESULT_TYPE}') {
    var pending = pendingCalls[data.requestId]
    if (!pending) return
    delete pendingCalls[data.requestId]
    if (data.ok) pending.resolve(data.value)
    else { var error = new Error(data.error || 'Plugin action failed'); error.code = data.errorCode; if (typeof data.retryAfterMs === 'number') error.retryAfterMs = data.retryAfterMs; pending.reject(error) }
  } else if (data.type === '${PANEL_PUSH_TYPE}' && Array.isArray(data.pushes)) {
    data.pushes.forEach(function (push) {
      var handlers = push && Object.hasOwn(pushHandlers, push.kind) && pushHandlers[push.kind]
      if (!handlers) return
      handlers.slice().forEach(function (handler) { try { handler(push) } catch {} })
    })
  }
})
</script>
</head>
${pluginHtml}`
}
