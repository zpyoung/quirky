import { MOBILE_PANEL_BRIDGE_MAX_CHARS } from '../../../src/shared/plugins/mobile-plugin-panel-wire'
import {
  mobilePluginActions,
  PANEL_ACTION_REQUEST_TYPE,
  PANEL_OPEN_LINK_TYPE,
  PANEL_PUSH_TYPE
} from '../../../src/shared/plugins/plugin-panel-session-wire'
import {
  PANEL_SHELL_LANGUAGE_PLACEHOLDER,
  PLUGIN_PANEL_CSP
} from '../../../src/shared/plugins/plugin-panel-shell'
import { containRuntimePluginPanelHtml } from '../../../src/shared/plugins/runtime-plugin-panels'
import type { MobileHostToolPanel } from './bridge/bridge-host-tool-verb'
import { inlineScriptLiteral } from '../components/inline-script-json'

export const MOBILE_PLUGIN_PANEL_DELIVER = '__quirkyPluginPanelDeliver'

export function buildMobilePluginPanelDocument(
  html: string,
  nonce: string,
  title: string,
  place?: Pick<MobileHostToolPanel, 'slotId' | 'projectKey' | 'resourceId'>
): string {
  const { slotId, projectKey, resourceId } = place ?? {}
  const slot = place && { kind: 'panel-slot', slotId, projectKey, resourceId }
  const child = inlineScriptLiteral(
    containRuntimePluginPanelHtml(html.replace(PANEL_SHELL_LANGUAGE_PLACEHOLDER, ''))
  )
  const config = inlineScriptLiteral({
    nonce,
    title,
    requestType: PANEL_ACTION_REQUEST_TYPE,
    linkType: PANEL_OPEN_LINK_TYPE,
    allowed: mobilePluginActions,
    maxChars: MOBILE_PANEL_BRIDGE_MAX_CHARS,
    deliver: MOBILE_PLUGIN_PANEL_DELIVER,
    opening: slot && { type: PANEL_PUSH_TYPE, pushes: [slot] }
  })
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${PLUGIN_PANEL_CSP}; frame-src 'none'; child-src 'none'; worker-src 'none'"><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;color-scheme:light dark}iframe{display:block}</style></head><body><script>
(function () {
  'use strict';
  var config = ${config};
  var native = window.ReactNativeWebView;
  var iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.setAttribute('referrerpolicy', 'no-referrer');
  iframe.setAttribute('allow', "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'");
  iframe.title = config.title;
  function send(message) {
    if (!native) return;
    var json;
    try { json = JSON.stringify(message); } catch { return; }
    if (json.length <= config.maxChars) native.postMessage(json);
  }
  var loaded = false;
  iframe.addEventListener('load', function () {
    if (loaded) {
      iframe.remove();
      send({ nonce: config.nonce, kind: 'closed' });
    } else if (config.opening) {
      iframe.contentWindow.postMessage(config.opening, '*');
    }
    loaded = true;
  });
  var windowStart = 0;
  var messages = 0;
  window.addEventListener('message', function (event) {
    if (event.source !== iframe.contentWindow) return;
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    var link = data.type === config.linkType;
    if (link ? typeof data.href !== 'string' : data.type !== config.requestType ||
        typeof data.requestId !== 'string' || data.requestId.length > 128 ||
        typeof data.action !== 'string') return;
    var now = Date.now();
    if (now - windowStart >= 10000) { windowStart = now; messages = 0; }
    if (++messages > 120) return;
    if (link) {
      send({ nonce: config.nonce, kind: 'link', href: data.href });
      return;
    }
    if (config.allowed.indexOf(data.action) < 0) {
      iframe.contentWindow.postMessage({ type: 'quirky-panel-action-result', requestId: data.requestId,
        ok: false, errorCode: 'panel_forbidden', error: 'This action is not available on mobile.' }, '*');
      return;
    }
    send({ nonce: config.nonce, kind: 'action', data: data });
  });
  Object.defineProperty(window, config.deliver, { value: function (message) {
    if (iframe.isConnected) iframe.contentWindow.postMessage(message, '*');
  }});
  iframe.srcdoc = ${child};
  document.body.appendChild(iframe);
})();
</script></body></html>`
}

export function allowsMobilePluginPanelNavigation(url: string, isTopFrame: boolean): boolean {
  return isTopFrame ? url === 'about:blank' : url === 'about:srcdoc'
}
