/**
 * The desktop browser bridge: a managed SSH host's quirkyd forwards browser commands from the host's
 * own `quirky` CLI to a desktop that opted in with "Allow this host's quirky CLI to control Quirky".
 *
 * Both sides gate on DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY: quirkyd advertises it in status, and
 * the desktop declares it on the socket it attaches with. A peer without it never attaches, so the
 * CLI gets DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE instead of a silent hang.
 */
import { z } from 'zod'
import { DESKTOP_BROWSER_BRIDGE_FILE_TRANSFER_CAPABILITY } from './desktop-browser-bridge-file-transfer-protocol'

export const DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY = 'browser.desktopBridge.v1'
/**
 * Declared by a desktop that understands a `cancel` event. quirkyd never sends one to a desktop
 * without it: an older desktop drops its whole attachment on an event type it cannot parse.
 */
export const DESKTOP_BROWSER_BRIDGE_CANCEL_CAPABILITY = 'browser.desktopBridge.cancel.v1'
/** Older desktops re-parse params and would drop expectUrl, so commands carrying it need this. */
export const DESKTOP_BROWSER_BRIDGE_EXPECT_URL_CAPABILITY = 'browser.desktopBridge.expect-url.v1'
export const DESKTOP_BROWSER_BRIDGE_TAB_CREATE_FOCUS_CAPABILITY =
  'browser.desktopBridge.tab-create-focus.v1'
/** Older desktops drop the attachment on methods outside their allowlist. */
export const DESKTOP_BROWSER_BRIDGE_TAB_ANNOTATIONS_CAPABILITY =
  'browser.desktopBridge.tab-annotations.v1'
export const DESKTOP_BROWSER_BRIDGE_PAGE_TOOLS_CAPABILITY = 'browser.desktopBridge.page-tools.v1'

const PAGE_TOOLS_METHODS = [
  'browser.pdf',
  'browser.network',
  'browser.setDevice',
  'browser.setMedia',
  'browser.setOffline',
  'browser.geolocation',
  'browser.storage.local.get',
  'browser.storage.local.set',
  'browser.storage.local.clear',
  'browser.storage.session.get',
  'browser.storage.session.set',
  'browser.storage.session.clear'
] as const

export const DESKTOP_BROWSER_BRIDGE_METHOD_CAPABILITIES: Readonly<
  Record<string, string | undefined>
> = {
  'browser.tabAnnotations': DESKTOP_BROWSER_BRIDGE_TAB_ANNOTATIONS_CAPABILITY,
  'browser.upload': DESKTOP_BROWSER_BRIDGE_FILE_TRANSFER_CAPABILITY,
  'browser.download': DESKTOP_BROWSER_BRIDGE_FILE_TRANSFER_CAPABILITY,
  ...Object.fromEntries(
    PAGE_TOOLS_METHODS.map((method) => [method, DESKTOP_BROWSER_BRIDGE_PAGE_TOOLS_CAPABILITY])
  )
}

export const DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE = 'desktop_browser_bridge_unavailable'
export const DESKTOP_BROWSER_BRIDGE_NOT_FORWARDED_CODE = 'desktop_browser_bridge_not_forwarded'
export const DESKTOP_BROWSER_BRIDGE_SCOPE_CODE = 'desktop_browser_bridge_out_of_scope'
export const DESKTOP_BROWSER_BRIDGE_UNROUTED_CODE = 'desktop_browser_bridge_unrouted'

export const DESKTOP_BROWSER_BRIDGE_SETTING_LABEL = "Allow this host's quirky CLI to control Quirky"

/** The desktop also withholds the bridge while this host's pages browse from the desktop's own network. */
export const DESKTOP_BROWSER_BRIDGE_ROUTING_SETTING_LABEL = 'Settings › Browser › SSH workspaces'
export const DESKTOP_BROWSER_BRIDGE_ROUTING_OPT_OUT_LABEL =
  'Hosts browsing from this device instead'

export const DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_MESSAGE = `No Quirky desktop is sharing its browser with this host. On your desktop, open this host's SSH settings and turn on "${DESKTOP_BROWSER_BRIDGE_SETTING_LABEL}", make sure ${DESKTOP_BROWSER_BRIDGE_ROUTING_SETTING_LABEL} is "SSH host" and this host isn't listed under "${DESKTOP_BROWSER_BRIDGE_ROUTING_OPT_OUT_LABEL}", and keep the host connected. The desktop needs a Quirky version that supports it.`

/**
 * The only commands a host may run on the desktop browser. Narrower than the relay bridge before
 * 1.4.225: file exchanges are staged. Raw agent-browser, desktop clipboard, cookies,
 * request headers, profiles and certificate overrides are excluded.
 */
export const DESKTOP_BROWSER_BRIDGE_METHODS: ReadonlySet<string> = new Set([
  'browser.tabList',
  'browser.tabCurrent',
  'browser.tabShow',
  'browser.tabAnnotations',
  'browser.tabSwitch',
  'browser.tabCreate',
  'browser.tabClose',
  'browser.goto',
  'browser.back',
  'browser.forward',
  'browser.reload',
  'browser.snapshot',
  'browser.screenshot',
  'browser.fullScreenshot',
  'browser.get',
  'browser.is',
  'browser.find',
  'browser.wait',
  'browser.eval',
  'browser.console',
  'browser.click',
  'browser.dblclick',
  'browser.fill',
  'browser.type',
  'browser.select',
  'browser.check',
  'browser.focus',
  'browser.clear',
  'browser.selectAll',
  'browser.hover',
  'browser.drag',
  'browser.scroll',
  'browser.scrollIntoView',
  'browser.highlight',
  'browser.keypress',
  'browser.keyboardInsertText',
  'browser.mouseMove',
  'browser.mouseDown',
  'browser.mouseUp',
  'browser.mouseClick',
  'browser.mouseWheel',
  'browser.viewport',
  'browser.dialogAccept',
  'browser.dialogDismiss',
  'browser.upload',
  'browser.download',
  ...PAGE_TOOLS_METHODS
])

/** Main asks the renderer, which owns the workspace-to-host map, what a host may reach. */
export type RemoteCliBrowserScopeQuery = {
  requestId: string
  environmentId: string
  workspaceId?: string
  pageId?: string
}

/** The workspace the host may use for this command, or null to refuse it. */
export type RemoteCliBrowserScopeReply = { requestId: string; workspaceId: string | null }

export function isDesktopBrowserBridgeMethod(method: string): boolean {
  return DESKTOP_BROWSER_BRIDGE_METHODS.has(method)
}

const Identity = z.string().min(1).max(256)
const MAX_FORWARDED_PARAMS_BYTES = 1024 * 1024
const MAX_WORKSPACE_ID_LENGTH = 16 * 1024

export const DesktopBrowserBridgeAttachParams = z.object({
  bridgeClientId: Identity
})

export const DesktopBrowserBridgeRequest = z.object({
  type: z.literal('request'),
  requestId: Identity,
  method: z.string().refine(isDesktopBrowserBridgeMethod, 'method is not forwarded'),
  /** How long quirkyd waits for this answer; the desktop never starts the command after it. */
  timeoutMs: z
    .number()
    .int()
    .positive()
    .max(60 * 60_000)
    .optional(),
  /** The workspace quirkyd resolved the caller's selector to; absent when it named none. */
  // Why longer than an identity: a worktree id embeds the repository's absolute path.
  workspaceId: z.string().min(1).max(MAX_WORKSPACE_ID_LENGTH).optional(),
  params: z
    .record(z.string(), z.unknown())
    .refine(
      (value) => JSON.stringify(value).length <= MAX_FORWARDED_PARAMS_BYTES,
      'params exceed the forwarded size budget'
    )
})
export type DesktopBrowserBridgeRequest = z.infer<typeof DesktopBrowserBridgeRequest>

export const DesktopBrowserBridgeEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), attachmentId: Identity }),
  DesktopBrowserBridgeRequest,
  /** quirkyd stopped waiting for this request; the desktop must not start or continue it. */
  z.object({ type: z.literal('cancel'), requestId: Identity })
])
export type DesktopBrowserBridgeEvent = z.infer<typeof DesktopBrowserBridgeEvent>

const BridgeError = z.object({
  code: z.string().min(1).max(128),
  message: z.string().max(4096),
  data: z.unknown().optional()
})

export const DesktopBrowserBridgeResultParams = z.discriminatedUnion('ok', [
  z.object({
    attachmentId: Identity,
    requestId: Identity,
    ok: z.literal(true),
    result: z.unknown()
  }),
  z.object({
    attachmentId: Identity,
    requestId: Identity,
    ok: z.literal(false),
    error: BridgeError
  })
])
export type DesktopBrowserBridgeResultParams = z.infer<typeof DesktopBrowserBridgeResultParams>

// Routed tabs can still display local files; those remain off-limits to hosts.
// Allow chrome-error: so hosts can navigate away from failed loads.
const HOST_REACHABLE_DOCUMENT_PROTOCOLS = new Set([
  'http:',
  'https:',
  'about:',
  'blob:',
  'data:',
  'chrome-error:'
])

export function isHostReachableDocument(url: string): boolean {
  try {
    return HOST_REACHABLE_DOCUMENT_PROTOCOLS.has(new URL(url).protocol)
  } catch {
    return url === ''
  }
}
