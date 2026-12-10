/**
 * Decides, on quirkyd, whether a browser RPC from this host's own `quirky` CLI goes to an attached
 * desktop. Only the local CLI is forwarded: a paired client calling quirkyd is never bounced back
 * to a desktop.
 */
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { BrowserError } from '../../browser/browser-error'
import {
  DESKTOP_BROWSER_BRIDGE_METHOD_CAPABILITIES,
  DESKTOP_BROWSER_BRIDGE_NOT_FORWARDED_CODE,
  DESKTOP_BROWSER_BRIDGE_TAB_CREATE_FOCUS_CAPABILITY,
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_MESSAGE,
  isDesktopBrowserBridgeMethod
} from '../../../shared/desktop-browser-bridge-protocol'
import { BROWSER_EXPECT_URL_UNSUPPORTED_CODE } from '../../../shared/browser-expected-url'
import {
  BROWSER_ATOMIC_POINTER_RUNTIME_CAPABILITY,
  requiresAtomicBrowserPointer
} from '../../../shared/browser-runtime-capabilities'
import { browserWaitRequestTimeoutMs } from '../../../shared/browser-wait-timeout'
import { BROWSER_CLIENT_FILE_CHANNEL_MAX_FILES_PER_COMMAND } from '../../../shared/browser-client-file-channel-protocol'
import type { RpcCallerIdentity } from '../rpc/rpc-caller-identity'
import { assertClientOpenableUrl } from '../browser/browser-client-page-opening'
import type { DesktopBrowserBridgeRegistry } from './desktop-browser-bridge-registry'

export type DesktopBrowserBridgeRoute = { handled: false } | { handled: true; result: unknown }

const DEFAULT_TIMEOUT_MS = 60_000
const MAX_TIMEOUT_MS = 10 * 60_000
const DOWNLOAD_TIMEOUT_MS = 65_000

export async function routeDesktopBrowserBridgeRpc(options: {
  method: string
  params: unknown
  caller: RpcCallerIdentity | undefined
  hostEnabled: boolean
  registry: DesktopBrowserBridgeRegistry
  /** This host serves browser commands itself: its own engine, or a desktop hosting its pages. */
  localBrowserAvailable: boolean
  resolveWorkspace(selector: string): Promise<{ id: string }>
  signal?: AbortSignal
}): Promise<DesktopBrowserBridgeRoute> {
  const { method } = options
  if (
    !options.hostEnabled ||
    options.caller?.kind !== 'local-cli' ||
    !method.startsWith('browser.')
  ) {
    return { handled: false }
  }
  // Why tabCreate: open-url is `tab create --url` to the desktop, so it adds no new desktop surface
  // and an older bridged desktop already runs it under the same scope, URL and focus rules.
  const forwardedMethod = method === 'browser.openUrl' ? 'browser.tabCreate' : method
  const forwarded = isDesktopBrowserBridgeMethod(forwardedMethod)
  if (!options.registry.hasAttachment()) {
    if (options.localBrowserAvailable || !forwarded || method === 'browser.tabCreate') {
      return { handled: false }
    }
    throw new BrowserError(
      DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
      DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_MESSAGE
    )
  }
  if (!forwarded) {
    throw new BrowserError(
      DESKTOP_BROWSER_BRIDGE_NOT_FORWARDED_CODE,
      `${method} cannot run from an SSH host while a desktop shares its browser. Nothing ran in the host browser.`
    )
  }
  const params: Record<string, unknown> = isRecord(options.params) ? { ...options.params } : {}
  if (forwardedMethod === 'browser.tabCreate' && params.profileId !== undefined) {
    throw new BrowserError(
      'invalid_argument',
      'Drop --profile or open the tab on the desktop. The desktop chooses the profile for tabs an SSH host opens.'
    )
  }
  if (forwardedMethod === 'browser.tabCreate' && params.placement !== undefined) {
    throw new BrowserError(
      'invalid_argument',
      'Drop --headless while a Quirky desktop shares its browser with this host; later commands go to that desktop.'
    )
  }
  if (method === 'browser.openUrl') {
    assertClientOpenableUrl(String(params.url))
  }
  let workspaceId: string | undefined
  // Why resolve here: only quirkyd knows this host's selectors (path:, branch:, active).
  if (typeof params.worktree === 'string' && params.worktree.length > 0) {
    workspaceId = (await options.resolveWorkspace(params.worktree)).id
    params.worktree = `id:${workspaceId}`
  } else {
    delete params.worktree
  }
  const hostFiles = await hostFileTransfer(forwardedMethod, params)
  // After every await: forward picks the newest attachment, which may have changed by now.
  if (params.expectUrl !== undefined && !options.registry.newestAttachmentEnforcesExpectUrl()) {
    throw new BrowserError(
      BROWSER_EXPECT_URL_UNSUPPORTED_CODE,
      'The Quirky desktop sharing its browser cannot check --expect-url. Update Quirky on that desktop or drop the flag.'
    )
  }
  if (
    requiresAtomicBrowserPointer(forwardedMethod, params) &&
    !options.registry.newestAttachmentDeclares(BROWSER_ATOMIC_POINTER_RUNTIME_CAPABILITY)
  ) {
    throw new BrowserError(
      DESKTOP_BROWSER_BRIDGE_NOT_FORWARDED_CODE,
      'The Quirky desktop sharing its browser does not support atomic or positioned mouse commands. Update that desktop.'
    )
  }
  const required =
    forwardedMethod === 'browser.tabCreate' && params.activate === true
      ? DESKTOP_BROWSER_BRIDGE_TAB_CREATE_FOCUS_CAPABILITY
      : DESKTOP_BROWSER_BRIDGE_METHOD_CAPABILITIES[forwardedMethod]
  if (required && !options.registry.newestAttachmentDeclares(required)) {
    throw new BrowserError(
      DESKTOP_BROWSER_BRIDGE_NOT_FORWARDED_CODE,
      forwardedMethod === 'browser.tabCreate'
        ? 'The Quirky desktop sharing its browser is too old to bring a new tab to the front. Update Quirky on that desktop or drop --focus.'
        : forwardedMethod === 'browser.tabAnnotations'
          ? 'The Quirky desktop sharing its browser cannot read tab notes. Update Quirky on that desktop.'
          : `The Quirky desktop sharing its browser cannot run ${method} for this host. Update that desktop.`
    )
  }
  const result = await options.registry.forward(
    { method: forwardedMethod, params, ...(workspaceId ? { workspaceId } : {}), ...hostFiles },
    { timeoutMs: forwardTimeoutMs(forwardedMethod, params), signal: options.signal }
  )
  return { handled: true, result }
}

async function hostFileTransfer(
  method: string,
  params: Record<string, unknown>
): Promise<{ readablePaths?: string[]; downloadPath?: string }> {
  if (method === 'browser.upload') {
    const paths: unknown[] = Array.isArray(params.files) ? params.files : []
    if (paths.length === 0 || paths.length > BROWSER_CLIENT_FILE_CHANNEL_MAX_FILES_PER_COMMAND) {
      throw new BrowserError(
        'invalid_argument',
        `Name up to ${BROWSER_CLIENT_FILE_CHANNEL_MAX_FILES_PER_COMMAND} files to upload.`
      )
    }
    const readablePaths: string[] = []
    for (const path of paths) {
      if (typeof path !== 'string' || !isAbsolute(path)) {
        throw new BrowserError(
          'invalid_argument',
          `Cannot upload ${String(path)}: use an absolute path.`
        )
      }
      const info = await stat(path).catch(() => null)
      if (!info?.isFile()) {
        throw new BrowserError(
          'invalid_argument',
          `Cannot upload ${path}: an SSH upload must name a regular file.`
        )
      }
      readablePaths.push(path)
    }
    return { readablePaths }
  }
  if (method === 'browser.download') {
    const downloadPath = params.path
    if (typeof downloadPath !== 'string' || !isAbsolute(downloadPath)) {
      throw new BrowserError(
        'invalid_argument',
        `--path must be an absolute path: ${String(downloadPath)}`
      )
    }
    delete params.path
    return { downloadPath }
  }
  return {}
}

function forwardTimeoutMs(method: string, params: Record<string, unknown>): number {
  if (method === 'browser.download') {
    return DOWNLOAD_TIMEOUT_MS
  }
  return method === 'browser.wait'
    ? Math.min(browserWaitRequestTimeoutMs(params.timeout), MAX_TIMEOUT_MS)
    : DEFAULT_TIMEOUT_MS
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}
