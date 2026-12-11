import { closeBrowserClientExecutorPages } from './browser-client-page-executor-close'
import {
  BrowserClientProfileSwitches,
  switchBrowserClientPageProfile
} from './browser-client-page-profile-switch'
import {
  BROWSER_CLIENT_HOST_PAGE_INVENTORY_MAX_PAGES,
  type BrowserClientHostedPageInventory,
  type BrowserClientHostCommandEvent,
  type BrowserClientHostCommandResult
} from '../../shared/browser-client-host-protocol'
import {
  cleanupRetainedBrowserClientPage,
  type BrowserClientPageRendererIdentity
} from './browser-client-page-cleanup'
import { assertBrowserClientPageAdmission } from './browser-client-page-admission'
import {
  assertBrowserClientPageCommandNotAborted,
  assertCurrentBrowserClientPageRenderer
} from './browser-client-page-command-admission'
import { createReservedBrowserClientPage } from './browser-client-page-creation'
import { retireSupersededExecutionHostPages } from './browser-client-page-execution-host-supersession'
import {
  browserClientPageCommandFailure,
  BrowserClientPageCommandError,
  isBrowserClientPageCleanupFailure
} from './browser-client-page-command-failure'
import { BrowserClientPageNavigationFence } from './browser-client-page-navigation-fence'
import { executeBrowserClientPageReconciliationCommand } from './browser-client-page-reconciliation'
import {
  prepareDiscardedClientPageCommand,
  saveDiscardedClientPage,
  wakeDiscardedClientPage,
  type DiscardedClientPage
} from './browser-client-page-discarded'
import type { BrowserClientPageSavedHistory } from './browser-client-page-saved-history'
import {
  findBrowserClientPageByWebContentsId,
  retainedBrowserClientPageCookieJar,
  retireBrowserClientRetainedPage,
  type BrowserClientPageCookieJar,
  type BrowserClientRetainedPage
} from './browser-client-page-retained-state'
import {
  createBrowserClientPageInventory,
  recordBrowserClientPagePublishedUrl,
  snapshotBrowserClientPageInventoryList,
  updateBrowserClientPageInventoryCurrentUrl
} from './browser-client-page-inventory'
import {
  executeBrowserClientPageAutomationCommand,
  navigateBrowserClientPageCommand
} from './browser-client-page-command-execution'
import { publishBrowserClientRetainedPage } from './browser-client-page-availability'
import {
  pageAuthorityIdentity,
  type BrowserClientPageAuthorityIdentity,
  type BrowserClientPageCommandExecutorDependencies
} from './browser-client-page-command-executor-dependencies'

export class BrowserClientPageCommandExecutor {
  private readonly maxPages: number
  private readonly pages = new Map<string, BrowserClientRetainedPage>()
  private readonly creatingPages = new Map<string, BrowserClientHostedPageInventory>()
  private readonly failedPages = new Map<string, BrowserClientHostedPageInventory>()
  private readonly discardedPages = new Map<string, DiscardedClientPage>()
  private readonly runningCommands = new Map<string, number>()
  private readonly failedCreateCleanups = new Map<
    string,
    { cleanup: () => Promise<void>; inFlight: Promise<void> | null }
  >()
  private readonly profileSwitches = new BrowserClientProfileSwitches()
  private readonly navigationFence = new BrowserClientPageNavigationFence()
  private closePromise: Promise<void> | null = null
  private authority: BrowserClientPageAuthorityIdentity
  private authorityTransitioning = false
  private closed = false

  constructor(private readonly dependencies: BrowserClientPageCommandExecutorDependencies) {
    this.authority = pageAuthorityIdentity(dependencies)
    this.maxPages = dependencies.maxPages ?? BROWSER_CLIENT_HOST_PAGE_INVENTORY_MAX_PAGES
    if (
      !Number.isInteger(this.maxPages) ||
      this.maxPages < 1 ||
      this.maxPages > BROWSER_CLIENT_HOST_PAGE_INVENTORY_MAX_PAGES
    ) {
      throw new Error('browser_client_page_limit_invalid')
    }
  }

  async handle(
    event: BrowserClientHostCommandEvent,
    signal: AbortSignal
  ): Promise<BrowserClientHostCommandResult> {
    if (this.closed || this.authorityTransitioning || this.navigationFence.isFenced) {
      return {
        status: 'failed',
        errorCode: 'browser_client_page_executor_closed'
      }
    }
    const { browserPageId } = event
    this.runningCommands.set(browserPageId, (this.runningCommands.get(browserPageId) ?? 0) + 1)
    try {
      const value = await this.executeCommand(event, signal)
      return value === undefined ? { status: 'completed' } : { status: 'completed', value }
    } catch (error) {
      return browserClientPageCommandFailure(error, signal)
    } finally {
      const count = this.runningCommands.get(browserPageId)
      if (count === 1) {
        this.runningCommands.delete(browserPageId)
      } else if (count !== undefined) {
        this.runningCommands.set(browserPageId, count - 1)
      }
    }
  }

  private async executeCommand(
    event: BrowserClientHostCommandEvent,
    signal: AbortSignal
  ): Promise<unknown> {
    assertBrowserClientPageCommandNotAborted(signal)
    const discarded = this.discardedPages.get(event.browserPageId)
    if (
      discarded &&
      (await prepareDiscardedClientPageCommand(
        discarded,
        event,
        signal,
        (page, next, reclaimSignal) => this.wakeDiscardedPage(page, next, reclaimSignal),
        (id, generation) => this.retirePage(id, generation)
      ))
    ) {
      return
    }
    switch (event.command.type) {
      case 'switchProfile':
        return switchBrowserClientPageProfile({
          event,
          signal,
          switches: this.profileSwitches,
          pages: this.pages,
          dependencies: {
            ...this.dependencies,
            ...this.authority
          },
          assertAvailable: () =>
            this.navigationFence.assertAvailable(this.closed || this.authorityTransitioning),
          commit: (page) => {
            publishBrowserClientRetainedPage(this.dependencies, this.pages, page)
            this.dependencies.onPageGuestReady?.(page.registration)
          },
          cleanup: (page, releaseUploads) => this.cleanupPage(page, undefined, releaseUploads)
        })
      case 'createPage':
        return this.createPage(event, signal)
      case 'navigate':
        return navigateBrowserClientPageCommand(
          this.pages,
          this.dependencies.routeWebContents,
          event,
          signal
        )
      case 'automation':
        return executeBrowserClientPageAutomationCommand(
          this.pages,
          this.dependencies.executeAutomation,
          event,
          signal,
          this.dependencies
        )
      case 'reclaimPage':
      case 'closePage':
      case 'restorePage':
        return executeBrowserClientPageReconciliationCommand(
          {
            pages: this.pages,
            failedPages: this.failedPages,
            retryFailedCreation: (browserPageId) => this.retryFailedCreation(browserPageId),
            routeWebContents: this.dependencies.routeWebContents,
            assertAvailable: () =>
              this.navigationFence.assertAvailable(this.closed || this.authorityTransitioning),
            createPage: (command, commandSignal) => this.createPage(command, commandSignal),
            navigate: (command, commandSignal) =>
              navigateBrowserClientPageCommand(
                this.pages,
                this.dependencies.routeWebContents,
                command,
                commandSignal
              ),
            retirePage: (browserPageId, generation) => this.retirePage(browserPageId, generation),
            cleanupPage: (page, previousRendererPage) =>
              this.cleanupPage(page, previousRendererPage)
          },
          event,
          signal
        )
    }
  }

  discardIdlePage(
    browserPageId: string,
    webContentsId: number,
    history: BrowserClientPageSavedHistory
  ): boolean {
    const page = this.pages.get(browserPageId)
    if (
      this.closed ||
      this.authorityTransitioning ||
      this.navigationFence.isFenced ||
      this.runningCommands.has(browserPageId) ||
      !this.dependencies.routeWebContents.restoreGuestHistory ||
      !page ||
      page.registration.webContentsId !== webContentsId ||
      page.retiring ||
      page.reconciling ||
      page.inventory.state !== 'active' ||
      !page.lifecycleClaim.isCurrent() ||
      !page.renderer.isCurrent()
    ) {
      return false
    }
    const discarded = saveDiscardedClientPage(page, history, () =>
      this.cleanupPage(page, undefined, false)
    )
    if (!discarded) {
      return false
    }
    page.retiring = discarded.freeing
    this.pages.delete(browserPageId)
    this.discardedPages.set(browserPageId, discarded)
    void discarded.freeing.catch(() => {
      this.discardedPages.delete(browserPageId)
      this.failedPages.set(browserPageId, { ...page.inventory, state: 'outcomeUnknown' })
      this.dependencies.onPageUnavailable?.(browserPageId, page.generation)
    })
    return true
  }

  async wakeForRenderer(
    browserPageId: string,
    pageHostGeneration: number,
    rendererId: number
  ): Promise<boolean> {
    if (this.closed || this.authorityTransitioning || this.navigationFence.isFenced) {
      return false
    }
    const page = this.discardedPages.get(browserPageId)
    if (
      !page ||
      page.generation !== pageHostGeneration ||
      page.retiring ||
      !page.rendererEpochCurrent
    ) {
      return false
    }
    const renderer = this.dependencies.selectRenderer()
    assertCurrentBrowserClientPageRenderer(renderer)
    if (renderer.rendererWebContentsId !== rendererId) {
      return false
    }
    await this.wakeDiscardedPage(page)
    return this.pages.get(browserPageId)?.renderer.rendererWebContentsId === rendererId
  }

  private wakeDiscardedPage(
    discarded: DiscardedClientPage,
    event = discarded.createEvent,
    reclaimSignal?: AbortSignal
  ): Promise<void> {
    const { browserPageId } = event
    return wakeDiscardedClientPage(
      discarded,
      event,
      async (signal, priorMetadataRevision) => {
        this.navigationFence.assertAvailable(this.closed || this.authorityTransitioning)
        try {
          await this.createReservedPage(
            event,
            signal,
            { history: discarded.history, priorMetadataRevision },
            (page) => {
              const url = discarded.inventory.currentUrl
              if (url) {
                page.inventory = updateBrowserClientPageInventoryCurrentUrl(page.inventory, url)
              }
              this.discardedPages.delete(browserPageId)
            }
          )
        } catch (error) {
          if (isBrowserClientPageCleanupFailure(error)) {
            this.discardedPages.delete(browserPageId)
            this.failedPages.set(browserPageId, { ...discarded.inventory, state: 'outcomeUnknown' })
          }
          throw error
        }
      },
      reclaimSignal
    )
  }

  hasPage(browserPageId: string, pageHostGeneration: number): boolean {
    return this.pages.get(browserPageId)?.generation === pageHostGeneration
  }

  hostsPage(browserPageId: string): boolean {
    return !this.closed && (this.pages.has(browserPageId) || this.discardedPages.has(browserPageId))
  }

  pageCookieJar(browserPageId: string): BrowserClientPageCookieJar | null {
    if (this.closed || this.authorityTransitioning || this.navigationFence.isFenced) {
      return null
    }
    const discarded = this.discardedPages.get(browserPageId)
    return discarded && !discarded.retiring && discarded.rendererEpochCurrent
      ? { partition: discarded.partition, browserProfileId: discarded.inventory.browserProfileId }
      : retainedBrowserClientPageCookieJar(this.pages.get(browserPageId))
  }

  hasUnresolvedPage(browserPageId: string, pageHostGeneration: number): boolean {
    return this.failedPages.get(browserPageId)?.pageHostGeneration === pageHostGeneration
  }

  readonly recordPublishedPageUrl = (params: unknown): void =>
    recordBrowserClientPagePublishedUrl(this.pages, params)

  snapshotPageInventory(): readonly BrowserClientHostedPageInventory[] {
    return snapshotBrowserClientPageInventoryList(
      this.creatingPages,
      this.pages.values(),
      this.failedPages,
      this.discardedPages.values()
    )
  }

  close(): Promise<void> {
    this.closed = true
    return (this.closePromise ??= this.navigationFence.fenceBeforeCleanup(
      this.profileSwitches.withStagedPages(this.pages.values()),
      (claim) => this.dependencies.routeWebContents.revokeNavigation(claim),
      () => this.closePages()
    ))
  }

  fenceNavigation(): void {
    this.navigationFence.fence(this.profileSwitches.withStagedPages(this.pages.values()), (claim) =>
      this.dependencies.routeWebContents.revokeNavigation(claim)
    )
  }

  beginAuthorityTransition(): void {
    if (this.closed || this.authorityTransitioning) {
      throw new Error('browser_client_page_authority_transition_unavailable')
    }
    this.authorityTransitioning = true
    for (const page of this.discardedPages.values()) {
      page.rendererEpochCurrent = false
      page.waking?.controller.abort()
    }
    this.navigationFence.revoke(
      this.profileSwitches.withStagedPages(this.pages.values()),
      (claim) => this.dependencies.routeWebContents.revokeNavigation(claim)
    )
  }

  completeAuthorityTransition(input: BrowserClientPageAuthorityIdentity): void {
    if (this.closed || !this.authorityTransitioning || !input.authorityConnectionIdentity) {
      throw new Error('browser_client_page_authority_transition_unavailable')
    }
    this.authority = pageAuthorityIdentity(input)
    this.authorityTransitioning = false
  }

  async retirePage(browserPageId: string, pageHostGeneration: number): Promise<boolean> {
    const discarded = this.discardedPages.get(browserPageId)
    if (discarded?.generation === pageHostGeneration) {
      discarded.retiring = true
      discarded.waking?.controller.abort()
      await discarded.waking?.promise.catch(() => undefined)
      await discarded.freeing
      this.discardedPages.delete(browserPageId)
      await this.dependencies.uploadStaging?.releasePage(browserPageId)
      return true
    }
    return retireBrowserClientRetainedPage(
      this.pages,
      this.failedPages,
      browserPageId,
      pageHostGeneration,
      (page) => this.cleanupPage(page)
    )
  }

  private retryFailedCreation(browserPageId: string): Promise<void> | null {
    const failure = this.failedCreateCleanups.get(browserPageId)
    if (!failure) {
      return null
    }
    return (failure.inFlight ??= Promise.resolve()
      .then(failure.cleanup)
      .then(() => {
        this.failedCreateCleanups.delete(browserPageId)
        this.failedPages.delete(browserPageId)
      })
      .catch((cause: unknown) => {
        throw new BrowserClientPageCommandError('browser_client_page_cleanup_failed', { cause })
      })
      .finally(() => {
        failure.inFlight = null
      }))
  }

  private async createPage(
    event: BrowserClientHostCommandEvent,
    signal: AbortSignal
  ): Promise<void> {
    if (event.command.type !== 'createPage') {
      throw new BrowserClientPageCommandError('browser_client_page_command_invalid')
    }
    assertBrowserClientPageAdmission(
      [this.pages, this.creatingPages, this.failedPages, this.discardedPages],
      this.maxPages,
      event.browserPageId
    )
    const unknownInventory = createBrowserClientPageInventory(event, 'outcomeUnknown')
    this.creatingPages.set(event.browserPageId, unknownInventory)
    try {
      await this.createReservedPage(event, signal)
    } catch (error) {
      if (isBrowserClientPageCleanupFailure(error)) {
        this.failedPages.set(event.browserPageId, unknownInventory)
      }
      throw error
    } finally {
      this.creatingPages.delete(event.browserPageId)
    }
  }

  private async createReservedPage(
    event: BrowserClientHostCommandEvent,
    signal: AbortSignal,
    restore?: { history: BrowserClientPageSavedHistory; priorMetadataRevision: number },
    onPublish?: (page: BrowserClientRetainedPage) => void
  ): Promise<void> {
    await createReservedBrowserClientPage(
      {
        ...this.dependencies,
        ...this.authority,
        retireSupersededExecutionHostPages: (route) =>
          retireSupersededExecutionHostPages(
            [...this.pages.values(), ...this.discardedPages.values()],
            route,
            (id, generation) => this.retirePage(id, generation)
          )
      },
      event,
      signal,
      () => this.navigationFence.assertAvailable(this.closed || this.authorityTransitioning),
      (page) => {
        onPublish?.(page)
        publishBrowserClientRetainedPage(this.dependencies, this.pages, page)
        this.dependencies.onPageGuestReady?.(page.registration)
      },
      (cleanup) => {
        this.failedCreateCleanups.set(event.browserPageId, { cleanup, inFlight: null })
      },
      restore
    )
  }

  // Why: the download relay only knows the guest WebContents, and staging is keyed by page identity.
  findPageByWebContentsId(webContentsId: number): BrowserClientHostedPageInventory | undefined {
    // A staged profile-switch guest already owns its downloads while it loads the page.
    return findBrowserClientPageByWebContentsId(
      this.profileSwitches.withStagedPages(this.pages.values()),
      webContentsId
    )?.inventory
  }

  private async cleanupPage(
    page: BrowserClientRetainedPage,
    previousRendererPage?: BrowserClientPageRendererIdentity,
    releaseUploads = true
  ): Promise<void> {
    page.releaseAvailabilityWatch?.()
    page.releaseAvailabilityWatch = undefined
    this.dependencies.guestBinding.release(page.registration)
    return cleanupRetainedBrowserClientPage(
      page,
      {
        routeWebContents: this.dependencies.routeWebContents,
        retireAutomation: this.dependencies.retireAutomation,
        releaseUploadStaging: async () => {
          if (releaseUploads) {
            await this.dependencies.uploadStaging?.releasePage(page.inventory.browserPageId)
          }
        }
      },
      previousRendererPage
    )
  }

  private async closePages(): Promise<void> {
    const suspended = [...this.discardedPages.values()]
    for (const page of suspended) {
      page.waking?.controller.abort()
    }
    await Promise.allSettled(suspended.map((page) => page.waking?.promise ?? page.freeing))
    this.discardedPages.clear()
    return closeBrowserClientExecutorPages({
      profileSwitches: this.profileSwitches,
      creatingPages: this.creatingPages,
      failedPages: this.failedPages,
      pages: this.pages,
      cleanupPage: (page) => this.cleanupPage(page),
      uploadStaging: this.dependencies.uploadStaging
    })
  }
}
