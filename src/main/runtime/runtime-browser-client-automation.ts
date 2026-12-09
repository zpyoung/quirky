import { isAbsolute } from 'node:path'
import { BrowserClientAutomationMethod } from '../../shared/browser-client-automation-protocol'
import { browserExpectedUrlMismatchError } from '../browser/browser-expected-page-url'
import { BrowserError } from '../browser/browser-error'
import { browserClientPageDesktopDataRefusal } from '../browser/browser-client-page-desktop-data-refusal'
import {
  AGENT_DOWNLOAD_REPLY_DEADLINE_MS,
  AGENT_DOWNLOAD_START_TIMEOUT_MS
} from '../../shared/browser-agent-download-timing'
import { withTimeout } from '../../shared/promise-timeout-fallback'
import type { BrowserHostLeaseRegistry } from './browser-host/browser-host-lease-registry'
import type {
  RuntimeBrowserClientPage,
  RuntimeBrowserPageRegistry
} from './runtime-browser-page-registry'
import { isAgentRpcCaller, type RpcCallerIdentity } from './rpc/rpc-caller-identity'
import {
  browserClientPathDownloads,
  grantClientPageUploadReads
} from './browser-client-agent-file-transfers'

export type ClientHostedBrowserRpcRoute = { handled: false } | { handled: true; result: unknown }

type ClientAutomationRoute = {
  method: string
  params: unknown
  pages: RuntimeBrowserPageRegistry
  leases: BrowserHostLeaseRegistry
  caller?: RpcCallerIdentity
  signal?: AbortSignal
  resolveWorkspace(selector: string): Promise<{ id: string }>
}

export async function routeRuntimeBrowserClientAutomation(
  options: ClientAutomationRoute
): Promise<ClientHostedBrowserRpcRoute> {
  const method = BrowserClientAutomationMethod.safeParse(options.method)
  if (!method.success || !isRecord(options.params)) {
    return { handled: false }
  }
  const page = await resolveTargetPage(options.params, options.pages, options.resolveWorkspace)
  if (!page) {
    return { handled: false }
  }
  const dataRefusal = browserClientPageDesktopDataRefusal(method.data, options.params)
  if (dataRefusal) {
    throw new BrowserError(dataRefusal.code, dataRefusal.message)
  }
  if (method.data === 'browser.exec') {
    throw new BrowserError(
      'browser_client_exec_unsupported',
      'Use typed browser commands for pages shown on a paired desktop; raw commands would run on that desktop.'
    )
  }
  if (method.data === 'browser.download') {
    if (!isAgentRpcCaller(options.caller)) {
      throw new BrowserError(
        'browser_client_download_path_unsupported',
        'Run this download on the Quirky host that owns the page to save it there.'
      )
    }
    return { handled: true, result: await downloadToHostPath(options, page, options.params) }
  }
  if (method.data !== 'browser.upload' || !Array.isArray(options.params.files)) {
    options.signal?.throwIfAborted()
    return {
      handled: true,
      result: await issueOnClientPage(options, page, method.data, options.params)
    }
  }
  const files: unknown[] = options.params.files
  const absolutePaths = files.filter(
    (file): file is string => typeof file === 'string' && isAbsolute(file)
  )
  if (absolutePaths.length && !isAgentRpcCaller(options.caller)) {
    throw new BrowserError(
      'invalid_argument',
      'Only a CLI on this host can upload an absolute host path.'
    )
  }
  const release = absolutePaths.length
    ? grantClientPageUploadReads(
        options.pages,
        page.browserPageId,
        page.placement.pageHostGeneration,
        absolutePaths
      )
    : undefined
  if (release) {
    options.signal?.addEventListener('abort', release, { once: true })
  }
  try {
    options.signal?.throwIfAborted()
    return {
      handled: true,
      result: await issueOnClientPage(options, page, method.data, options.params)
    }
  } finally {
    if (release) {
      options.signal?.removeEventListener('abort', release)
      release()
    }
  }
}

async function issueOnClientPage(
  { leases }: ClientAutomationRoute,
  page: RuntimeBrowserClientPage,
  method: BrowserClientAutomationMethod,
  params: Record<string, unknown>
): Promise<unknown> {
  const issued = leases.issueClientPageCommand(
    {
      authorityRuntimeId: leases.authorityRuntimeId,
      authorityEpoch: leases.authorityEpoch,
      browserPageId: page.browserPageId,
      browserHostClientId: page.placement.browserHostClientId,
      browserHostGeneration: page.placement.browserHostGeneration,
      pageHostGeneration: page.placement.pageHostGeneration
    },
    {
      type: 'automation',
      method,
      params
    }
  )
  const result = await issued.result
  if (result.status === 'failed') {
    throw result.expectedUrlMismatch
      ? browserExpectedUrlMismatchError(result.expectedUrlMismatch)
      : new Error(result.errorCode)
  }
  return result.value
}

async function downloadToHostPath(
  options: ClientAutomationRoute,
  page: RuntimeBrowserClientPage,
  params: Record<string, unknown>
): Promise<{ path: string }> {
  const { path, ...target } = params
  if (typeof path !== 'string') {
    throw new BrowserError('invalid_argument', '--path must be an absolute path.')
  }
  const deadline = Date.now() + AGENT_DOWNLOAD_REPLY_DEADLINE_MS
  const download = browserClientPathDownloads(options.pages).reserve(
    page.browserPageId,
    path,
    page.placement.pageHostGeneration
  )
  options.signal?.addEventListener('abort', download.release, { once: true })
  let keepTransfer = false
  try {
    options.signal?.throwIfAborted()
    const started = await issueOnClientPage(options, page, 'browser.download', {
      ...target,
      downloadTransferId: download.transferId
    })
    if (!isRecord(started) || started.downloadStarted !== true) {
      throw new BrowserError(
        'browser_download_not_started',
        `Clicking ${String(target.selector)} did not start a download within ${AGENT_DOWNLOAD_START_TIMEOUT_MS / 1000}s.`
      )
    }
    const result = await withTimeout(download.finished, Math.max(0, deadline - Date.now()), null)
    if (!result) {
      keepTransfer = true
      throw new BrowserError(
        'browser_download_in_progress',
        `The download is still in progress and will be saved to ${path}.`
      )
    }
    if ('failure' in result) {
      throw new BrowserError('browser_download_failed', result.failure)
    }
    return result
  } finally {
    options.signal?.removeEventListener('abort', download.release)
    if (!keepTransfer) {
      download.release()
    }
  }
}

async function resolveTargetPage(
  params: Record<string, unknown>,
  pages: RuntimeBrowserPageRegistry,
  resolveWorkspace: (selector: string) => Promise<{ id: string }>
) {
  if (typeof params.page === 'string' && params.page.length > 0) {
    const page = pages.getPage(params.page)
    if (
      page &&
      typeof params.worktree === 'string' &&
      page.workspaceId !== (await resolveWorkspace(params.worktree)).id
    ) {
      throw new BrowserError(
        'browser_tab_not_found',
        `Browser page ${params.page} was not found in this worktree.`
      )
    }
    return page
  }
  if (typeof params.worktree !== 'string' || params.worktree.length === 0) {
    return undefined
  }
  const workspace = await resolveWorkspace(params.worktree)
  return pages.listPages(workspace.id).find((page) => page.active)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}
