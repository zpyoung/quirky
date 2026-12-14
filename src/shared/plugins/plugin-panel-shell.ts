import {
  PANEL_ACTION_REQUEST_TYPE,
  PANEL_ACTION_RESULT_TYPE,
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
  '--radius'
] as const

export function buildPluginPanelShellHtml(pluginHtml: string): string {
  // The inline ping responder proves the frame's event loop is alive; the
  // renderer watchdog demotes the panel when pongs stop arriving.
  const prelude =
    '<!doctype html>\n' +
    `<html class="${PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER}" lang="${PANEL_SHELL_LANGUAGE_PLACEHOLDER}">\n` +
    '<head>\n' +
    '<meta charset="utf-8">\n' +
    `<meta http-equiv="Content-Security-Policy" content="${PLUGIN_PANEL_CSP}">\n` +
    `<style>:root{${PANEL_SHELL_TOKENS_PLACEHOLDER}}</style>\n` +
    '<style>:where(html.light){color-scheme:light}:where(html.dark){color-scheme:dark}</style>\n' +
    '<script>\n' +
    "'use strict'\n" +
    '// Host policy: plugin panels are documents, never browsing contexts.\n' +
    "if (window.navigation && typeof window.navigation.addEventListener === 'function') {\n" +
    "  window.navigation.addEventListener('navigate', function (event) {\n" +
    '    if (event.cancelable) event.preventDefault()\n' +
    '  })\n' +
    '}\n' +
    "try { Object.defineProperty(window, 'open', { value: function (url) { openLink(url); return null }, writable: false, configurable: false }) }\n" +
    'catch (_) { try { window.open = function (url) { openLink(url); return null } } catch (_) {} }\n' +
    'function openLink(raw) {\n' +
    '  try {\n' +
    '    var url = new URL(String(raw), document.baseURI)\n' +
    "    if (url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'file:') {\n" +
    `      window.parent.postMessage({ type: '${PANEL_OPEN_LINK_TYPE}', href: url.href }, '*')\n` +
    '    }\n' +
    '  } catch (_) {}\n' +
    '}\n' +
    "window.addEventListener('click', function (event) {\n" +
    '  var node = event.target\n' +
    '  while (node && node !== document) {\n' +
    "    if (node.nodeType === 1 && node.tagName === 'A' && node.hasAttribute('href')) {\n" +
    '      event.preventDefault()\n' +
    '      event.stopImmediatePropagation()\n' +
    "      openLink(node.getAttribute('href'))\n" +
    '      return\n' +
    '    }\n' +
    '    node = node.parentNode\n' +
    '  }\n' +
    '}, true)\n' +
    "window.addEventListener('submit', function (event) {\n" +
    '  event.preventDefault()\n' +
    '  event.stopImmediatePropagation()\n' +
    '}, true)\n' +
    'var pendingCalls = {}\n' +
    'var pushHandlers = { "service-event": [], "service-status": [], "publish": [], "panel-command": [], "panel-slot": [] }\n' +
    'var panelView = null\n' +
    'var callCounter = 0\n' +
    'function call(action, params) {\n' +
    '  return new Promise(function (resolve, reject) {\n' +
    "    var requestId = 'q' + (++callCounter) + '-' + Math.random().toString(36).slice(2)\n" +
    '    pendingCalls[requestId] = { resolve: resolve, reject: reject }\n' +
    `    window.parent.postMessage({ type: '${PANEL_ACTION_REQUEST_TYPE}', requestId: requestId, action: action, params: params }, '*')\n` +
    '  })\n' +
    '}\n' +
    'window.quirky = Object.freeze({\n' +
    `  view: function (version, capture, restore) {
    if (!Number.isSafeInteger(version) || version < 1 || typeof capture !== 'function' || typeof restore !== 'function') throw new Error('Invalid panel view')
    panelView = { version: version, capture: capture, restore: restore }
  },
` +
    '  call: call,\n' +
    '  service: Object.freeze({\n' +
    "    fetch: function (serviceId, path, init) { return call('service.fetch', { serviceId: serviceId, path: path, init: init }) }\n" +
    '  }),\n' +
    '  commands: Object.freeze({\n' +
    "    invoke: function (id, args) { return call('commands.invoke', { id: id, args: args }).then(function (value) { return value && value.result }) }\n" +
    '  }),\n' +
    '  on: function (kind, handler) {\n' +
    '    var handlers = pushHandlers[kind]\n' +
    "    if (!handlers || typeof handler !== 'function') return function () {}\n" +
    '    handlers.push(handler)\n' +
    '    return function () {\n' +
    '      var index = handlers.indexOf(handler)\n' +
    '      if (index !== -1) handlers.splice(index, 1)\n' +
    '    }\n' +
    '  }\n' +
    '})\n' +
    "window.addEventListener('message', function (event) {\n" +
    '  var data = event.data\n' +
    '  if (event.source !== window.parent || !data) return\n' +
    `  if (data.type === 'quirky.view.capture' && event.ports[0]) {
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
  }
` +
    `  if (data.type === '${PANEL_PING_TYPE}') {\n` +
    `    window.parent.postMessage({ type: '${PANEL_PONG_TYPE}', pingId: data.pingId }, '*')\n` +
    `  } else if (data.type === '${PANEL_ACTION_RESULT_TYPE}') {\n` +
    '    var pending = pendingCalls[data.requestId]\n' +
    '    if (!pending) return\n' +
    '    delete pendingCalls[data.requestId]\n' +
    '    if (data.ok) pending.resolve(data.value)\n' +
    "    else { var error = new Error(data.error || 'Plugin action failed'); error.code = data.errorCode; if (typeof data.retryAfterMs === 'number') error.retryAfterMs = data.retryAfterMs; pending.reject(error) }\n" +
    `  } else if (data.type === '${PANEL_PUSH_TYPE}' && Array.isArray(data.pushes)) {\n` +
    '    data.pushes.forEach(function (push) {\n' +
    '      var handlers = push && pushHandlers[push.kind]\n' +
    '      if (!handlers) return\n' +
    '      handlers.slice().forEach(function (handler) { try { handler(push) } catch (_) {} })\n' +
    '    })\n' +
    '  }\n' +
    '})\n' +
    '</script>\n' +
    '</head>\n'
  return prelude + pluginHtml
}
