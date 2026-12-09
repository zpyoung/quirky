import type {
  BrowserBackResult,
  BrowserClickResult,
  BrowserGotoResult,
  BrowserReloadResult
} from '../../../shared/runtime-types'
import type {
  BrowserCommandTargetParams,
  RuntimeBrowserCommandHost
} from './browser-command-contracts'
import type { RuntimeBrowserCommandTargets } from './browser-command-targets'
import { browserSiteDisplayController } from '../../browser/browser-site-display-controller'
import type { BrowserPageZoomDirection } from '../../../shared/browser-page-zoom'
import type { BrowserSiteColorScheme } from '../../../shared/browser-site-display'
import { findBrowserGuestText } from '../../browser/browser-guest-find'

export class RuntimeBrowserNavigation {
  constructor(
    private readonly host: Pick<
      RuntimeBrowserCommandHost,
      'getAvailableAuthoritativeWindow' | 'notifyHeadlessBrowserSessionTabsChanged'
    >,
    private readonly targets: Pick<
      RuntimeBrowserCommandTargets,
      | 'requireAgentBrowserBridge'
      | 'resolveBrowserCommandTarget'
      | 'notifyRendererNavigation'
      | 'resolveBrowserPageWebContents'
    >
  ) {}

  async browserClick(
    params: { element: string } & BrowserCommandTargetParams
  ): Promise<BrowserClickResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    const bridge = this.targets.requireAgentBrowserBridge()
    const result = await bridge.click(params.element, target.worktreeId, target.browserPageId)
    // Why: clicks can trigger navigation, so push the tab's live URL/title to the renderer even when automation targeted a non-active page.
    const page = bridge.getPageInfo(target.worktreeId, target.browserPageId)
    if (page) {
      this.targets.notifyRendererNavigation(page.browserPageId, page.url, page.title)
    }
    return result
  }

  async browserGoto(
    params: { url: string } & BrowserCommandTargetParams
  ): Promise<BrowserGotoResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    const bridge = this.targets.requireAgentBrowserBridge()
    const result = await bridge.goto(params.url, target.worktreeId, target.browserPageId)
    const pageId = bridge.getActivePageId(target.worktreeId, target.browserPageId)
    if (pageId) {
      this.targets.notifyRendererNavigation(pageId, result.url, result.title)
    }
    if (!this.host.getAvailableAuthoritativeWindow() && target.worktreeId) {
      this.host.notifyHeadlessBrowserSessionTabsChanged?.(target.worktreeId)
    }
    return result
  }

  async browserBack(params: BrowserCommandTargetParams): Promise<BrowserBackResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    const bridge = this.targets.requireAgentBrowserBridge()
    const result = await bridge.back(target.worktreeId, target.browserPageId)
    const pageId = bridge.getActivePageId(target.worktreeId, target.browserPageId)
    if (pageId) {
      this.targets.notifyRendererNavigation(pageId, result.url, result.title)
    }
    return result
  }

  async browserReload(
    params: BrowserCommandTargetParams & { ignoreCache?: boolean }
  ): Promise<BrowserReloadResult> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    const bridge = this.targets.requireAgentBrowserBridge()
    const result = params.ignoreCache
      ? await bridge.reload(target.worktreeId, target.browserPageId, true)
      : await bridge.reload(target.worktreeId, target.browserPageId)
    const pageId = bridge.getActivePageId(target.worktreeId, target.browserPageId)
    if (pageId) {
      this.targets.notifyRendererNavigation(pageId, result.url, result.title)
    }
    return result
  }

  async browserStop(params: BrowserCommandTargetParams): Promise<{ stopped: true }> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    const { webContents } = this.targets.resolveBrowserPageWebContents(
      target.worktreeId,
      target.browserPageId
    )
    webContents.stop()
    return { stopped: true }
  }

  async browserFindInPage(
    params: BrowserCommandTargetParams & { text: string; forward?: boolean; findNext?: boolean },
    signal?: AbortSignal
  ) {
    const { text, forward, findNext } = params
    return findBrowserGuestText(
      await this.resolvePageGuest(params),
      text,
      { forward, findNext },
      signal
    )
  }

  async browserStopFindInPage(params: BrowserCommandTargetParams): Promise<{ stopped: true }> {
    const guest = await this.resolvePageGuest(params)
    guest.stopFindInPage('clearSelection')
    return { stopped: true }
  }

  async browserSetAudioMuted(
    params: BrowserCommandTargetParams & { muted: boolean }
  ): Promise<{ muted: boolean }> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    const { webContents } = this.targets.resolveBrowserPageWebContents(
      target.worktreeId,
      target.browserPageId
    )
    webContents.setAudioMuted(params.muted)
    if (target.worktreeId) {
      this.host.notifyHeadlessBrowserSessionTabsChanged?.(target.worktreeId)
    }
    return { muted: params.muted }
  }

  private async resolvePageGuest(
    params: BrowserCommandTargetParams
  ): Promise<Electron.WebContents> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets.resolveBrowserPageWebContents(target.worktreeId, target.browserPageId)
      .webContents
  }

  async browserZoom(params: BrowserCommandTargetParams & { direction: BrowserPageZoomDirection }) {
    return browserSiteDisplayController.zoomPage(
      (await this.resolvePageGuest(params)).id,
      params.direction
    )
  }

  async browserSiteDisplay(params: BrowserCommandTargetParams) {
    return browserSiteDisplayController.getPageDisplay((await this.resolvePageGuest(params)).id)
  }

  async browserSetSiteColorScheme(
    params: BrowserCommandTargetParams & { colorScheme: BrowserSiteColorScheme | null }
  ) {
    return browserSiteDisplayController.setColorScheme(
      (await this.resolvePageGuest(params)).id,
      params.colorScheme
    )
  }

  async browserForward(params: BrowserCommandTargetParams): Promise<unknown> {
    const target = await this.targets.resolveBrowserCommandTarget(params)
    return this.targets.requireAgentBrowserBridge().forward(target.worktreeId, target.browserPageId)
  }
}
