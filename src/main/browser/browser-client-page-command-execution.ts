import { z } from 'zod'
import type { BrowserClientAutomationMethod } from '../../shared/browser-client-automation-protocol'
import type { BrowserClientHostCommandEvent } from '../../shared/browser-client-host-protocol'
import {
  BROWSER_CLIENT_FILE_CHANNEL_REQUIRED_ERROR,
  requiresBrowserClientFileChannel
} from '../../shared/browser-client-file-channel-methods'
import { AGENT_DOWNLOAD_START_TIMEOUT_MS } from '../../shared/browser-agent-download-timing'
import { withTimeout } from '../../shared/promise-timeout-fallback'
import { normalizeBrowserNavigationUrl } from '../../shared/browser-url'
import { executeBrowserClientUploadCommand } from './browser-client-upload-command'
import type { BrowserClientPageCommandExecutorDependencies } from './browser-client-page-command-executor-dependencies'
import {
  assertBrowserClientPageCommandNotAborted,
  assertCurrentBrowserClientPageRenderer
} from './browser-client-page-command-admission'
import { BrowserClientPageCommandError } from './browser-client-page-command-failure'
import { browserClientPageDesktopDataRefusal } from './browser-client-page-desktop-data-refusal'
import { sameBrowserClientPageAuthority } from './browser-client-host-command-authority'
import type {
  BrowserClientPageLifecycleRegistry,
  BrowserClientRetainedPage
} from './browser-client-page-retained-state'
import { updateBrowserClientPageInventoryCurrentUrl } from './browser-client-page-inventory'

const DownloadTransferId = z.uuid()

export async function navigateBrowserClientPageCommand(
  pages: Map<string, BrowserClientRetainedPage>,
  routeWebContents: BrowserClientPageLifecycleRegistry,
  event: BrowserClientHostCommandEvent,
  signal: AbortSignal
): Promise<void> {
  if (event.command.type !== 'navigate') {
    throw new BrowserClientPageCommandError('browser_client_page_command_invalid')
  }
  const page = requireCommandPage(pages, event)
  assertBrowserClientPageCommandNotAborted(signal)
  assertCurrentBrowserClientPageRenderer(page.renderer)
  const normalized = normalizeBrowserNavigationUrl(event.command.url)
  if (!normalized || normalized.startsWith('file:')) {
    throw new BrowserClientPageCommandError('browser_client_page_navigation_invalid')
  }
  const navigated = await routeWebContents.navigateGuest(page.lifecycleClaim, normalized)
  if (!navigated) {
    throw new BrowserClientPageCommandError('browser_client_page_navigation_failed')
  }
  page.inventory = updateBrowserClientPageInventoryCurrentUrl(page.inventory, normalized)
}

export async function executeBrowserClientPageAutomationCommand(
  pages: Map<string, BrowserClientRetainedPage>,
  execute: (
    input: {
      browserPageId: string
      pageHostGeneration: number
      browserProfileId: string
      method: BrowserClientAutomationMethod
      params: Record<string, unknown>
      registration: BrowserClientRetainedPage['registration']
    },
    signal: AbortSignal
  ) => Promise<unknown>,
  event: BrowserClientHostCommandEvent,
  signal: AbortSignal,
  files: Pick<
    BrowserClientPageCommandExecutorDependencies,
    'fileChannel' | 'uploadStaging' | 'claimRelayedDownload'
  > = {}
): Promise<unknown> {
  if (event.command.type !== 'automation') {
    throw new BrowserClientPageCommandError('browser_client_page_command_invalid')
  }
  const page = requireCommandPage(pages, event)
  assertBrowserClientPageCommandNotAborted(signal)
  assertCurrentBrowserClientPageRenderer(page.renderer)
  const method = event.command.method
  const dataRefusal = browserClientPageDesktopDataRefusal(method, event.command.params)
  if (dataRefusal) {
    throw new BrowserClientPageCommandError(dataRefusal.code)
  }
  if (method === 'browser.exec') {
    throw new BrowserClientPageCommandError('browser_client_exec_unsupported')
  }
  if (
    method === 'browser.goto' &&
    typeof event.command.params.url === 'string' &&
    normalizeBrowserNavigationUrl(event.command.params.url)?.startsWith('file:')
  ) {
    throw new BrowserClientPageCommandError('browser_client_page_navigation_invalid')
  }
  const run = (
    params: Record<string, unknown>,
    runMethod: BrowserClientAutomationMethod = method
  ): Promise<unknown> =>
    execute(
      {
        browserPageId: event.browserPageId,
        pageHostGeneration: event.pageHostGeneration,
        browserProfileId: page.inventory.browserProfileId,
        method: runMethod,
        params,
        registration: page.registration
      },
      signal
    )
  if (!requiresBrowserClientFileChannel(method)) {
    return run(event.command.params)
  }
  if (method === 'browser.download') {
    const { selector, path, downloadTransferId, ...target } = event.command.params
    const transfer = DownloadTransferId.safeParse(downloadTransferId)
    if (path !== undefined || !transfer.success || typeof selector !== 'string') {
      throw new BrowserClientPageCommandError('browser_client_download_path_unsupported')
    }
    if (!files.fileChannel?.available || !files.claimRelayedDownload) {
      throw new BrowserClientPageCommandError(BROWSER_CLIENT_FILE_CHANNEL_REQUIRED_ERROR)
    }
    const claim = files.claimRelayedDownload(page.registration.webContentsId, transfer.data)
    signal.addEventListener('abort', claim.release, { once: true })
    try {
      assertBrowserClientPageCommandNotAborted(signal)
      await run({ ...target, element: selector }, 'browser.click')
      return {
        downloadStarted: await withTimeout(claim.started, AGENT_DOWNLOAD_START_TIMEOUT_MS, false)
      }
    } finally {
      signal.removeEventListener('abort', claim.release)
      claim.release()
    }
  }
  return executeBrowserClientUploadCommand({
    event,
    params: event.command.params,
    fileChannel: files.fileChannel,
    staging: files.uploadStaging,
    run
  })
}

function requireCommandPage(
  pages: Map<string, BrowserClientRetainedPage>,
  event: BrowserClientHostCommandEvent
): BrowserClientRetainedPage {
  const page = pages.get(event.browserPageId)
  if (
    !page ||
    page.generation !== event.pageHostGeneration ||
    page.retiring ||
    page.reconciling ||
    !sameBrowserClientPageAuthority(page.inventory, event)
  ) {
    throw new BrowserClientPageCommandError('browser_client_page_generation_stale')
  }
  return page
}
