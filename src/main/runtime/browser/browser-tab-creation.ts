import { createBrowserTabInRenderer } from './browser-tab-renderer-create'
import type { RuntimeNavigationTarget } from '../../../shared/runtime-navigation'
import type { BrowserPageCreationPlacement } from '../../../shared/browser-client-host-placement'
import type { BrowserTabSplitDirection } from '../../../shared/browser-tab-split-direction'
import {
  publishCreatedBrowserSessionTab,
  resolveBrowserTabCreateFocus
} from '../browser-tab-create-publication'
import { browserSessionRegistry } from '../../browser/browser-session-registry'
import { BrowserError } from '../../browser/browser-error'
import {
  waitForTabFirstLoad,
  waitForTabRegistration
} from '../../ipc/browser-tab-registration-wait'
import type { RuntimeBrowserCommandHost } from './browser-command-contracts'
import type { RuntimeBrowserCommandTargets } from './browser-command-targets'
import {
  createBrowserClientPage,
  openBrowserUrlOnClient,
  requestPairedBrowserHost,
  DEFAULT_BROWSER_PROFILE_ID
} from './browser-client-page-opening'
import { normalizeBrowserNavigationUrl } from '../../../shared/browser-url'

export class RuntimeBrowserTabCreation {
  constructor(
    private readonly host: Pick<
      RuntimeBrowserCommandHost,
      | 'getAgentBrowserBridge'
      | 'resolveBrowserWorkspace'
      | 'resolveBrowserNetworkExecutionHost'
      | 'getBrowserHostLeaseRegistry'
      | 'getBrowserHostRequestRegistry'
      | 'getRuntimeBrowserPageRegistry'
      | 'getAvailableAuthoritativeWindow'
      | 'getOffscreenBrowserBackend'
      | 'getAuthoritativeWindow'
      | 'markHeadlessBrowserSessionTabActive'
      | 'notifyHeadlessBrowserSessionTabsChanged'
      | 'serveBrowserTabs'
    >,
    private readonly targets: Pick<RuntimeBrowserCommandTargets, 'requireAgentBrowserBridge'>
  ) {}

  async browserTabCreate(
    params: {
      url?: string
      worktree?: string
      page?: string
      profileId?: string
      waitForRegistration?: boolean
      activate?: boolean
      navigation?: RuntimeNavigationTarget
      targetGroupId?: string
      placement?: BrowserPageCreationPlacement
      split?: BrowserTabSplitDirection
      splitFromTabId?: string
    },
    caller?: {
      pairedDeviceId?: string
      clientKind?: 'mobile' | 'runtime'
      opensPageLink?: boolean
      followsFromTabId?: string
      signal?: AbortSignal
    }
  ): Promise<{ browserPageId: string }> {
    const url = params.url ?? 'about:blank'
    const focus = resolveBrowserTabCreateFocus({
      activate: params.activate,
      navigation: params.navigation,
      clientKind: caller?.clientKind
    })
    // Why: every placement must accept folder workspaces, not only client-hosted pages (#21353).
    const worktree = params.worktree
      ? await this.host.resolveBrowserWorkspace(params.worktree)
      : undefined
    caller?.signal?.throwIfAborted()
    const worktreeId = worktree?.id
    const sessionPartition = browserSessionRegistry.resolveKnownPartition(params.profileId)
    if (!sessionPartition) {
      throw new BrowserError(
        'invalid_argument',
        `Browser profile ${params.profileId} was not found`
      )
    }
    // Why reject rather than ignore: a caller asking for a split pane should learn it got none.
    if (
      params.split &&
      (params.placement?.kind === 'client' || !this.host.getAvailableAuthoritativeWindow())
    ) {
      throw new BrowserError(
        'invalid_argument',
        'Opening a browser tab in a split pane needs a Quirky desktop window on this host.'
      )
    }
    if (params.placement?.kind === 'client') {
      return createBrowserClientPage(
        this.host,
        { ...params, placement: params.placement },
        {
          worktree,
          browserProfileId: params.profileId ?? browserSessionRegistry.getDefaultProfile().id,
          caller
        }
      )
    }
    // Why: headless serve has no renderer <webview>, so back the page with a main-process offscreen WebContents instead.
    if (caller?.opensPageLink || !this.host.getAvailableAuthoritativeWindow()) {
      if (
        worktree &&
        !caller?.pairedDeviceId &&
        !caller?.opensPageLink &&
        !params.placement &&
        !params.page &&
        !params.profileId &&
        this.host.getBrowserHostRequestRegistry?.().hasVolunteer()
      ) {
        const desktopUrl = normalizeBrowserNavigationUrl(url)
        if (
          desktopUrl === 'about:blank' ||
          desktopUrl?.startsWith('https://') ||
          desktopUrl?.startsWith('http://')
        ) {
          const lease = await requestPairedBrowserHost(this.host).catch((error: unknown) => {
            if (!(error instanceof BrowserError && error.code === 'browser_host_unavailable')) {
              throw error
            }
            return null
          })
          if (lease) {
            return createBrowserClientPage(
              this.host,
              {
                ...params,
                url: desktopUrl,
                placement: { kind: 'client', browserHostClientId: lease.browserHostClientId }
              },
              {
                worktree,
                browserProfileId: DEFAULT_BROWSER_PROFILE_ID,
                caller: { pairedDeviceId: lease.pairedDeviceId, clientKind: 'runtime' }
              }
            )
          }
        }
      }
      const offscreen = this.host.getOffscreenBrowserBackend()
      if (!offscreen) {
        throw new BrowserError('browser_error', 'This host does not support browser panes.')
      }
      // Why: the offscreen backend registers synchronously, so there is no webview-mount wait.
      const created = await offscreen.createTab({
        url,
        worktreeId,
        profileId: params.profileId,
        ...(params.page ? { browserPageId: params.page } : {})
      })
      if (worktreeId) {
        this.host.serveBrowserTabs?.opened({
          worktreeId,
          pageId: created.browserPageId,
          url,
          title: '',
          ...(params.profileId ? { profileId: params.profileId } : {}),
          ...(params.targetGroupId ? { groupId: params.targetGroupId } : {})
        })
      }
      publishCreatedBrowserSessionTab(this.host, {
        placementKind: 'offscreen',
        browserPageId: created.browserPageId,
        worktreeId,
        focus,
        ...(caller?.pairedDeviceId ? { clientNavigationId: caller.pairedDeviceId } : {}),
        opensPageLink: caller?.opensPageLink,
        followsFromTabId: caller?.followsFromTabId,
        targetGroupId: params.targetGroupId
      })
      return { browserPageId: created.browserPageId }
    }
    if (params.placement?.kind === 'server' && !caller?.pairedDeviceId) {
      throw new BrowserError(
        'invalid_argument',
        '--headless is available only on a windowless Quirky host.'
      )
    }
    const { browserPageId } = await createBrowserTabInRenderer(
      this.host,
      url,
      worktreeId,
      params.profileId,
      params.profileId ? sessionPartition : undefined,
      focus.focusesHost,
      params.page,
      params.split ? { direction: params.split, fromTabId: params.splitFromTabId } : undefined
    )

    // Why: the webview must mount and register before the tab is operable, so wait here (returning the ID anyway on timeout).
    if (params.waitForRegistration !== false) {
      try {
        await waitForTabRegistration(browserPageId)
      } catch {
        // Tab exists in the renderer even if the webview hasn't mounted; subsequent commands surface a clear error if it never loads.
      }
    }

    this.targets.requireAgentBrowserBridge()
    publishCreatedBrowserSessionTab(this.host, {
      placementKind: 'renderer',
      browserPageId,
      worktreeId,
      focus,
      ...(caller?.pairedDeviceId ? { clientNavigationId: caller.pairedDeviceId } : {}),
      targetGroupId: params.targetGroupId
    })

    // The guest loads the requested src on mount; a second navigation would resend the request.
    if (url && url !== 'about:blank' && params.waitForRegistration === undefined) {
      await waitForTabFirstLoad(browserPageId)
    }

    return { browserPageId }
  }

  async browserOpenUrlOnClient(
    params: { url: string; worktree: string; fromTabId?: string },
    options?: { signal?: AbortSignal }
  ): Promise<{ browserPageId: string }> {
    const { url, worktree, fromTabId } = params
    const fallback =
      !this.host.getAvailableAuthoritativeWindow() && this.host.getOffscreenBrowserBackend()
        ? () =>
            this.browserTabCreate(
              {
                url,
                worktree,
                placement: { kind: 'server' },
                activate: Boolean(fromTabId),
                ...(fromTabId ? { navigation: 'clients' } : {})
              },
              { followsFromTabId: fromTabId, signal: options?.signal }
            )
        : undefined
    return openBrowserUrlOnClient(this.host, params, { signal: options?.signal, fallback })
  }
}
