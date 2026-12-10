import { BrowserError } from '../browser/browser-error'
import { QUIRKY_BROWSER_BLANK_URL } from '../../shared/constants'
import { normalizeBrowserNavigationUrl } from '../../shared/browser-url'
import {
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_MESSAGE
} from '../../shared/desktop-browser-bridge-protocol'
import {
  BROWSER_HOST_UNAVAILABLE_MESSAGE,
  hasPairedPageHost
} from '../runtime/browser/browser-client-page-opening'
import type { RuntimeBrowserCommandHost } from '../runtime/browser/browser-command-contracts'
import { isDesktopBrowserBridgeHostEnabled } from '../runtime/desktop-browser-bridge/desktop-browser-bridge-registry'

const HEADLESS_HINT =
  "Nothing was opened. To use this host's own headless browser, rerun tab create with --headless."

function visibleBrowserUnavailable(): BrowserError {
  return isDesktopBrowserBridgeHostEnabled()
    ? new BrowserError(
        DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
        DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_MESSAGE
      )
    : new BrowserError('browser_host_unavailable', BROWSER_HOST_UNAVAILABLE_MESSAGE)
}

export function unplacedAgentTabError(
  params: { worktree?: string; url?: string; page?: string; split?: string },
  hasEngine: boolean
): BrowserError | null {
  const url = normalizeBrowserNavigationUrl(params.url ?? 'about:blank')
  const mismatch = !params.worktree
    ? 'A paired desktop needs a workspace for this tab; run tab create from one or pass --worktree.'
    : !(
          url === QUIRKY_BROWSER_BLANK_URL ||
          url?.startsWith('http://') ||
          url?.startsWith('https://')
        )
      ? 'A paired desktop can open only HTTP or HTTPS pages for this host.'
      : params.split
        ? 'A paired desktop cannot split a pane for this host; drop --split.'
        : params.page
          ? 'A paired desktop cannot open a tab with a page ID chosen by this host.'
          : null
  return mismatch
    ? new BrowserError('invalid_argument', hasEngine ? `${mismatch} ${HEADLESS_HINT}` : mismatch)
    : null
}

export function hiddenEngineTabRefusal(hasEngine: boolean): BrowserError {
  const { code, message } = visibleBrowserUnavailable()
  return new BrowserError(code, hasEngine ? `${message} ${HEADLESS_HINT}` : message)
}

export function explainMissingEngineTab(
  host: RuntimeBrowserCommandHost,
  call: () => unknown
): unknown {
  const explain = (error: unknown): never => {
    if (
      error instanceof BrowserError &&
      error.code === 'browser_no_tab' &&
      host.getRuntimeBrowserPageRegistry().listPages().length === 0 &&
      !hasPairedPageHost(host)
    ) {
      throw new BrowserError(error.code, `${error.message} ${visibleBrowserUnavailable().message}`)
    }
    throw error
  }
  try {
    const result = call()
    return result instanceof Promise ? result.catch(explain) : result
  } catch (error) {
    return explain(error)
  }
}
