import type { BrowserClientHostCommandEvent } from '../../shared/browser-client-host-protocol'
import {
  cleanupBrowserClientPage,
  type BrowserClientPageNetworkRoute as RetainedNetworkRoute,
  type BrowserClientPageRenderer
} from './browser-client-page-cleanup'
import {
  assertBrowserClientPageCommandNotAborted,
  assertCurrentBrowserClientPageRenderer,
  browserClientPageIdentity
} from './browser-client-page-command-admission'
import type { BrowserClientPageAuthorityIdentity } from './browser-client-page-command-executor-dependencies'
import { BrowserClientPageCommandError } from './browser-client-page-command-failure'
import type { BrowserClientPageGuestBinding } from './browser-client-page-guest-binding'
import { createBrowserClientPageInventory } from './browser-client-page-inventory'
import type {
  BrowserClientPageLifecycleRegistry,
  BrowserClientRetainedPage
} from './browser-client-page-retained-state'
import type {
  BrowserRouteGuestLifecycleClaim,
  BrowserRoutePageGuestIdentity
} from './browser-route-page-authority'
import type { BrowserRouteSessionRegistry } from './browser-route-session-registry'
import type { BrowserRouteSessionHandle } from './browser-route-session-state'
import type { BrowserClientPageSavedHistory } from './browser-client-page-saved-history'

type BrowserClientPageCreationDependencies = BrowserClientPageAuthorityIdentity & {
  quirkyProfileId: string
  storageScope: string
  retainNetworkRoute(executionHostKey: string, signal: AbortSignal): Promise<RetainedNetworkRoute>
  retireSupersededExecutionHostPages(route: RetainedNetworkRoute): Promise<void>
  selectRenderer(): BrowserClientPageRenderer
  routeSessions: Pick<BrowserRouteSessionRegistry, 'preparePage'>
  routeWebContents: BrowserClientPageLifecycleRegistry
  guestBinding: BrowserClientPageGuestBinding
}

export async function createReservedBrowserClientPage(
  dependencies: BrowserClientPageCreationDependencies,
  event: BrowserClientHostCommandEvent,
  signal: AbortSignal,
  assertAvailable: () => void,
  commit: (page: BrowserClientRetainedPage) => void,
  rememberFailedCleanup?: (cleanup: () => Promise<void>) => void,
  restore?: { history: BrowserClientPageSavedHistory; priorMetadataRevision: number }
): Promise<BrowserClientRetainedPage> {
  if (event.command.type !== 'createPage') {
    throw new BrowserClientPageCommandError('browser_client_page_command_invalid')
  }
  assertBrowserClientPageCommandNotAborted(signal)
  let route: RetainedNetworkRoute | null = null
  let routeSession: BrowserRouteSessionHandle | null = null
  let renderer: BrowserClientPageRenderer | null = null
  let registration: BrowserRoutePageGuestIdentity | null = null
  let lifecycleClaim: BrowserRouteGuestLifecycleClaim | null = null
  let mountAttempted = false
  let guestBound = false
  let stage:
    | 'retain_route'
    | 'retire_superseded'
    | 'select_renderer'
    | 'prepare_session'
    | 'mount_guest'
    | 'claim_lifecycle'
    | 'register_guest'
    | 'grant_navigation'
    | 'bind_guest'
    | 'restore_history'
    | 'publish_page' = 'retain_route'
  try {
    route = await dependencies.retainNetworkRoute(event.command.executionHostKey, signal)
    if (route.key !== event.command.executionHostKey) {
      throw new BrowserClientPageCommandError('browser_client_page_execution_host_stale')
    }
    stage = 'retire_superseded'
    // The started route proves this generation is current, so any page still holding an older key
    // for the same host owns a fenced tunnel and the partition's previous proxy endpoint.
    await dependencies.retireSupersededExecutionHostPages(route)
    assertBrowserClientPageCommandNotAborted(signal)
    assertAvailable()
    stage = 'select_renderer'
    renderer = dependencies.selectRenderer()
    assertCurrentBrowserClientPageRenderer(renderer)
    stage = 'prepare_session'
    routeSession = await dependencies.routeSessions.preparePage({
      ...(event.command.profile ? { profileMetadata: event.command.profile } : {}),
      identity: {
        quirkyProfileId: dependencies.quirkyProfileId,
        browserProfileId: event.command.browserProfileId,
        authorityConnectionIdentity: dependencies.authorityConnectionIdentity,
        executionHostIdentity: route.executionHostIdentity
      },
      compatibleIdentity: {
        quirkyProfileId: dependencies.quirkyProfileId,
        browserProfileId: event.command.browserProfileId,
        authorityConnectionIdentity: dependencies.pairingAuthorityConnectionIdentity,
        executionHostIdentity: route.executionHostIdentity
      },
      legacyIdentity: {
        quirkyProfileId: dependencies.quirkyProfileId,
        browserProfileId: event.command.browserProfileId,
        authorityConnectionIdentity: dependencies.legacyAuthorityConnectionIdentity,
        executionHostIdentity: route.legacyExecutionHostIdentity
      },
      storageScope: dependencies.storageScope,
      browserPageId: event.browserPageId,
      pageHostGeneration: event.pageHostGeneration,
      rendererWebContentsId: renderer.rendererWebContentsId,
      proxyEndpoint: route.proxyEndpoint
    })
    assertBrowserClientPageCommandNotAborted(signal)
    assertAvailable()
    assertCurrentBrowserClientPageRenderer(renderer)
    stage = 'mount_guest'
    const page = browserClientPageIdentity(event, routeSession.partition)
    mountAttempted = true
    const mounted = await renderer.mountPage(
      restore?.priorMetadataRevision
        ? { ...page, priorMetadataRevision: restore.priorMetadataRevision }
        : page,
      signal
    )
    registration = {
      ...page,
      rendererWebContentsId: renderer.rendererWebContentsId,
      webContentsId: mounted.webContentsId
    }
    stage = 'claim_lifecycle'
    lifecycleClaim = dependencies.routeWebContents.claimGuestLifecycle(registration)
    if (!lifecycleClaim) {
      throw new BrowserClientPageCommandError('browser_client_page_guest_observation_failed')
    }
    assertBrowserClientPageCommandNotAborted(signal)
    assertAvailable()
    assertCurrentBrowserClientPageRenderer(renderer)
    stage = 'register_guest'
    if (!dependencies.routeWebContents.registerGuest(registration)) {
      throw new BrowserClientPageCommandError('browser_client_page_guest_registration_failed')
    }
    stage = 'grant_navigation'
    if (!dependencies.routeWebContents.grantNavigation(registration)) {
      throw new BrowserClientPageCommandError('browser_client_page_navigation_grant_failed')
    }
    stage = 'bind_guest'
    // Before the first navigation: a download can start on it, and an unbound page cannot own one.
    dependencies.guestBinding.bind({
      registration,
      browserProfileId: event.command.browserProfileId
    })
    guestBound = true
    if (restore) {
      stage = 'restore_history'
      if (
        !(await dependencies.routeWebContents.restoreGuestHistory?.(
          lifecycleClaim,
          restore.history
        ))
      ) {
        throw new BrowserClientPageCommandError('browser_client_page_history_restore_failed')
      }
      assertBrowserClientPageCommandNotAborted(signal)
      assertAvailable()
      assertCurrentBrowserClientPageRenderer(renderer)
    }
    stage = 'publish_page'
    assertAvailable()
    const retainedPage = {
      generation: event.pageHostGeneration,
      inventory: createBrowserClientPageInventory(event, 'active'),
      metadataRevision: restore?.priorMetadataRevision ?? 0,
      createEvent: event,
      registration,
      lifecycleClaim,
      renderer,
      route,
      routeSession,
      retiring: null,
      reconciling: false
    }
    commit(retainedPage)
    return retainedPage
  } catch (error) {
    if (process.env.QUIRKY_E2E_BROWSER_PAGE_BOOTSTRAP === '1') {
      const code = error instanceof Error ? error.message : undefined
      const result =
        code === 'browser_client_page_renderer_unavailable' ||
        code === 'browser_client_page_renderer_attach_timeout' ||
        code === 'browser_client_page_renderer_operation_failed' ||
        code === 'browser_client_page_renderer_reply_invalid' ||
        code === 'browser_client_page_renderer_request_timeout' ||
        code === 'browser_client_page_renderer_subscriber_timeout' ||
        code === 'browser_route_partition_proxy_verification_failed' ||
        code === 'browser_route_partition_profile_unavailable' ||
        code === 'browser_route_partition_binding_conflict' ||
        code === 'browser_route_partition_binding_store_invalid' ||
        code === 'browser_client_network_route_authority_mismatch' ||
        code === 'browser_client_page_command_aborted'
          ? code
          : 'unclassified'
      console.warn('[e2e-browser-page-bootstrap]', stage, result)
    }
    if (guestBound && registration) {
      dependencies.guestBinding.release(registration)
    }
    const cleanupTarget = {
      guestMayExist: mountAttempted,
      lifecycleClaim,
      renderer,
      rendererPages: routeSession ? [browserClientPageIdentity(event, routeSession.partition)] : [],
      route,
      routeSession
    }
    const cleanup = () => cleanupBrowserClientPage(dependencies.routeWebContents, cleanupTarget)
    try {
      await cleanup()
    } catch (cleanupError) {
      rememberFailedCleanup?.(cleanup)
      throw new BrowserClientPageCommandError('browser_client_page_cleanup_failed', {
        cause: new AggregateError([error, cleanupError], 'Browser client page creation failed')
      })
    }
    throw error
  }
}
