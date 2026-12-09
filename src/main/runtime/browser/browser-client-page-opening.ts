import { randomUUID } from 'node:crypto'
import { BrowserError } from '../../browser/browser-error'
import { browserNetworkExecutionHostKey } from '../../browser/browser-network-execution-route'
import type { RuntimeNavigationTarget } from '../../../shared/runtime-navigation'
import { BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY } from '../../../shared/browser-client-automation-protocol'
import {
  BrowserHostAmbiguousError,
  BROWSER_HOST_WEBVIEW_CAPABILITY
} from '../browser-host/browser-host-capability-selection'
import type { BrowserHostLease } from '../browser-host/browser-host-lease-records'
import { BrowserHostUnresponsiveError } from '../browser-host/browser-host-request-registry'
import {
  publishCreatedBrowserSessionTab,
  resolveBrowserTabCreateFocus
} from '../browser-tab-create-publication'
import {
  createRuntimeBrowserClientPage,
  navigateRuntimeBrowserClientPage
} from '../runtime-browser-client-page-creation'
import type { RuntimeBrowserCommandHost } from './browser-command-contracts'

// Why no Electron import: a Node host with no browser engine places pages on a paired desktop too.
export type BrowserClientPageOpeningHost = Pick<
  RuntimeBrowserCommandHost,
  | 'getAgentBrowserBridge'
  | 'resolveBrowserWorkspace'
  | 'resolveBrowserNetworkExecutionHost'
  | 'getBrowserHostLeaseRegistry'
  | 'getBrowserHostRequestRegistry'
  | 'getRuntimeBrowserPageRegistry'
  | 'markHeadlessBrowserSessionTabActive'
  | 'notifyHeadlessBrowserSessionTabsChanged'
>

type ResolvedWorkspace = Awaited<ReturnType<RuntimeBrowserCommandHost['resolveBrowserWorkspace']>>

export type BrowserClientPageCreateParams = {
  url?: string
  page?: string
  activate?: boolean
  navigation?: RuntimeNavigationTarget
  targetGroupId?: string
  placement: { kind: 'client'; browserHostClientId: string }
}

export type BrowserClientPageCaller = { pairedDeviceId?: string; clientKind?: 'mobile' | 'runtime' }

export const DEFAULT_BROWSER_PROFILE_ID = 'default'

export const BROWSER_HOST_UNAVAILABLE_MESSAGE =
  'No paired Quirky desktop is hosting browser pages for this server. Keep a paired desktop connected and set Settings › Browser › Remote server workspaces to "This device". On older desktops, open a browser tab in one of this server’s workspaces first.'

/** Creates a page that renders on a paired desktop; this runtime owns its placement and rows. */
export async function createBrowserClientPage(
  host: BrowserClientPageOpeningHost,
  params: BrowserClientPageCreateParams,
  context: {
    worktree: ResolvedWorkspace | undefined
    browserProfileId: string
    caller: BrowserClientPageCaller | undefined
  }
): Promise<{ browserPageId: string }> {
  const { worktree, browserProfileId, caller } = context
  if (!caller?.pairedDeviceId) {
    throw new BrowserError(
      'forbidden',
      'Client-hosted browser pages require an authenticated paired runtime.'
    )
  }
  if (!worktree) {
    throw new BrowserError(
      'invalid_argument',
      'Client-hosted browser pages require an explicit workspace.'
    )
  }
  const url = params.url ?? 'about:blank'
  const focus = resolveBrowserTabCreateFocus({
    activate: params.activate,
    navigation: params.navigation,
    clientKind: caller.clientKind
  })
  const browserPageId = params.page ?? randomUUID()
  const executionHost = await host.resolveBrowserNetworkExecutionHost(worktree)
  const authority = host.getBrowserHostLeaseRegistry()
  const created = await createRuntimeBrowserClientPage(authority, {
    browserPageId,
    browserHostClientId: params.placement.browserHostClientId,
    pairedDeviceId: caller.pairedDeviceId,
    browserProfileId,
    executionHost,
    workspaceId: worktree.id
  })
  const pages = host.getRuntimeBrowserPageRegistry()
  pages.publishClientPage({
    browserPageId,
    workspaceId: worktree.id,
    browserProfileId,
    executionHostKey: browserNetworkExecutionHostKey(executionHost),
    placement: created.placement,
    pairedDeviceId: caller.pairedDeviceId,
    url: 'about:blank',
    loading: url !== 'about:blank',
    active: focus.startsActive
  })
  publishCreatedBrowserSessionTab(host, {
    placementKind: 'client',
    browserPageId,
    worktreeId: worktree.id,
    focus,
    clientNavigationId: caller.pairedDeviceId,
    targetGroupId: params.targetGroupId
  })
  if (url !== 'about:blank') {
    try {
      await navigateRuntimeBrowserClientPage(authority, {
        browserPageId,
        placement: created.placement,
        url
      })
      pages.updatePage(browserPageId, created.placement, { url, loading: false })
    } catch {
      pages.updatePage(browserPageId, created.placement, { loading: false })
    }
    host.notifyHeadlessBrowserSessionTabsChanged?.(worktree.id)
  }
  return { browserPageId }
}

type PairedBrowserOpenOptions = {
  signal?: AbortSignal
  fallback?: () => Promise<{ browserPageId: string }>
}

/** `quirky open-url` asks a paired desktop, then uses the host's own browser when available. */
export function openBrowserUrlOnClient(
  host: BrowserClientPageOpeningHost,
  params: { url: string; worktree: string },
  options?: PairedBrowserOpenOptions
): Promise<{ browserPageId: string }> {
  assertClientOpenableUrl(params.url)
  return createBrowserPageOnPairedHost(
    host,
    { url: params.url, worktree: params.worktree, activate: true, navigation: 'caller' },
    DEFAULT_BROWSER_PROFILE_ID,
    options
  )
}

/** `quirky open-url` opens only web pages, wherever the page ends up rendering. */
export function assertClientOpenableUrl(url: string): void {
  const protocol = new URL(url).protocol
  if (protocol !== 'http:' && protocol !== 'https:') {
    throw new BrowserError('invalid_argument', 'Only http(s) URLs can be opened on the client.')
  }
}

/** A page its caller did not place goes to the one paired desktop hosting this runtime's pages. */
export async function createBrowserPageOnPairedHost(
  host: BrowserClientPageOpeningHost,
  params: Omit<BrowserClientPageCreateParams, 'placement'> & { worktree?: string },
  browserProfileId: string,
  options?: PairedBrowserOpenOptions
): Promise<{ browserPageId: string }> {
  options?.signal?.throwIfAborted()
  const { worktree, ...rest } = params
  const workspace = worktree ? await host.resolveBrowserWorkspace(worktree) : undefined
  let lease: BrowserHostLease
  try {
    lease =
      options?.fallback && host.getBrowserHostRequestRegistry?.().hasVolunteer()
        ? await requestPairedBrowserHost(host)
        : await acquirePairedPageHost(host, workspace?.id)
  } catch (error) {
    if (
      options?.fallback &&
      error instanceof BrowserError &&
      error.code === 'browser_host_unavailable'
    ) {
      options.signal?.throwIfAborted()
      return options.fallback()
    }
    throw error
  }
  options?.signal?.throwIfAborted()
  return createBrowserClientPage(
    host,
    { ...rest, placement: { kind: 'client', browserHostClientId: lease.browserHostClientId } },
    {
      worktree: workspace,
      browserProfileId,
      caller: { pairedDeviceId: lease.pairedDeviceId, clientKind: 'runtime' }
    }
  )
}

/** True when a paired desktop could take a page now; an ambiguous pick still has a host. */
export function hasPairedPageHost(
  host: Pick<BrowserClientPageOpeningHost, 'getBrowserHostLeaseRegistry'>
): boolean {
  try {
    selectPairedPageHost(host)
    return true
  } catch (error) {
    return error instanceof Error && error.message === 'browser_host_ambiguous'
  }
}

async function acquirePairedPageHost(
  host: BrowserClientPageOpeningHost,
  workspaceId: string | undefined
): Promise<BrowserHostLease> {
  try {
    return selectPairedPageHost(host)
  } catch (error) {
    if (error instanceof BrowserHostAmbiguousError) {
      const workspaceHosts = new Set(
        host
          .getRuntimeBrowserPageRegistry()
          .listPages(workspaceId)
          .map((page) => page.placement.browserHostClientId)
      )
      let chosen: BrowserHostLease | undefined
      for (const id of error.browserHostClientIds) {
        const lease = selectPairedPageHost(host, id)
        const sameWorkspace = workspaceHosts.has(id)
        const chosenSameWorkspace = chosen && workspaceHosts.has(chosen.browserHostClientId)
        if (
          !chosen ||
          (sameWorkspace && !chosenSameWorkspace) ||
          (sameWorkspace === chosenSameWorkspace &&
            lease.browserHostGeneration > chosen.browserHostGeneration)
        ) {
          chosen = lease
        }
      }
      if (chosen) {
        return chosen
      }
    } else if (!(error instanceof Error && error.message === 'browser_host_unavailable')) {
      throw error
    }
  }
  return requestPairedBrowserHost(host)
}

export async function requestPairedBrowserHost(
  host: Pick<
    BrowserClientPageOpeningHost,
    'getBrowserHostLeaseRegistry' | 'getBrowserHostRequestRegistry'
  >
): Promise<BrowserHostLease> {
  const requests = host.getBrowserHostRequestRegistry?.()
  try {
    if (requests?.hasVolunteer()) {
      const requested = await requests.request()
      const lease = selectPairedPageHost(host, requested.browserHostClientId)
      if (lease.pairedDeviceId === requested.pairedDeviceId) {
        return lease
      }
    }
  } catch (error) {
    if (error instanceof BrowserHostUnresponsiveError) {
      throw new BrowserError(
        'browser_host_unavailable',
        'The paired desktop did not answer the request to host browser pages. Wake it and retry.'
      )
    }
    if (!(error instanceof Error && error.message === 'browser_host_unavailable')) {
      throw error
    }
  }
  throw new BrowserError('browser_host_unavailable', BROWSER_HOST_UNAVAILABLE_MESSAGE)
}

function selectPairedPageHost(
  host: Pick<BrowserClientPageOpeningHost, 'getBrowserHostLeaseRegistry'>,
  browserHostClientId?: string
): BrowserHostLease {
  return host
    .getBrowserHostLeaseRegistry()
    .select(browserHostClientId, [
      BROWSER_HOST_WEBVIEW_CAPABILITY,
      BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY
    ])
}
