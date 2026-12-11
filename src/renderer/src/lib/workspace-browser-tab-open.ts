import { createBrowserLinkHostMatcher } from './browser-link-owner'
export {
  canOpenRemoteLinkInWorkspaceBrowser,
  canOpenWorkspaceBrowserTabOnRuntime,
  canOpenWorkspaceBrowserTabOnSsh
} from './workspace-browser-route-eligibility'
import {
  isExpectedRuntimeBrowserRoute,
  isSshDeploymentClientBrowserRoute,
  isExpectedSshBrowserRoute
} from './workspace-browser-route-eligibility'
import type { BrowserLinkOpenContext, BrowserOpenOutcome } from './browser-link-destination'
import {
  workspaceBrowserLinkDestination,
  openClientWorkspaceBrowserLink,
  prepareRuntimeBrowserLink,
  materializedBrowserLinkOutcome
} from './workspace-browser-link-open'
import { createWebRuntimeSessionBrowserTab } from '@/runtime/web-runtime-browser-creation'
import {
  browserCreateFailureCode,
  type RuntimeBrowserOpenFailure
} from '@/runtime/web-runtime-browser-create-failure-code'
import { resolveWebRuntimeBrowserClientTargetGroup } from '@/runtime/web-runtime-browser-client-target-group'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { resolveNewBrowserTabProfile } from '@/store/slices/browser/browser-new-tab-profile'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host'
import type { SearchEngine } from '../../../shared/browser-url'
import type { BrowserClientHostPlacementPreference } from '../../../shared/browser-client-host-placement'
import type { TabSplitTarget } from '@/store/slices/tabs/tabs-slice-contract'
import { isLoopbackBrowserUrl } from '../../../shared/loopback-browser-url'
import {
  getClientCreationActionPolicy,
  type ClientCreationActionAvailability
} from './client-creation-action-policy'
import {
  getFloatingWorkspaceOperationRoute,
  resolveWorktreeOperationRoute
} from './worktree-operation-route'
import {
  BrowserOpenFailure,
  intentPresentation,
  openFailure,
  validateTarget
} from './workspace-browser-tab-presentation'

export type WorkspaceBrowserTabIntent = { kind: 'url' } | { kind: 'search'; engine: SearchEngine }

export type OpenWorkspaceBrowserTabRequest = {
  workspaceId: string
  linkContext?: BrowserLinkOpenContext
  onLinkOutcome?: (outcome: BrowserOpenOutcome) => void
  targetGroupId?: string
  /** Opens the tab in a new split beside this group instead of targetGroupId. */
  split?: TabSplitTarget
  /** Client-local unified tab id of the source; a source-following open omits targetGroupId. */
  afterTabId?: string
  url: string
  intent: WorkspaceBrowserTabIntent
  /** Keep the caller's current terminal/task surface selected while creating the tab. */
  focusOnCreate?: boolean
  /** Keep the caller's current workspace selected while creating the tab. */
  selectWorktree?: boolean
  expectedRuntimeEnvironmentId?: string
  expectedSshConnectionId?: string
  /** Keep an existing desktop provider, only after matching the asserted source owner. */
  allowClientBrowserFallback?: boolean
  allowSshDeviceBrowser?: boolean
  /** Override placement for links whose pane explicitly requires server ownership. */
  placementPreference?: BrowserClientHostPlacementPreference
}

async function createClientBrowserTab(
  state: AppState,
  request: OpenWorkspaceBrowserTabRequest,
  hostId: ExecutionHostId,
  presentation: { error: string; title: string },
  // Why: a desktop-hosted page in a runtime workspace stays owned by that runtime, or the
  // unified tab is disowned from its worktree (palette and activation skip it).
  ownerHostId: ExecutionHostId = hostId
): Promise<string | null> {
  if (request.linkContext) {
    const destination = workspaceBrowserLinkDestination(request, ownerHostId, null, hostId)
    const outcome = await openClientWorkspaceBrowserLink(request, destination, presentation.title)
    request.onLinkOutcome?.(outcome)
    return outcome.status === 'opened' ? outcome.result.browserPageId : null
  }
  try {
    const created = state.createBrowserTab(request.workspaceId, request.url, {
      activate: request.focusOnCreate !== false,
      browserRuntimeEnvironmentId: null,
      focusAddressBar: false,
      executionHostId: ownerHostId,
      ...resolveNewBrowserTabProfile(state, request.workspaceId, hostId),
      targetGroupId: request.targetGroupId,
      ...(request.split ? { split: request.split } : {}),
      ...(request.afterTabId ? { afterTabId: request.afterTabId } : {}),
      title: presentation.title
    })
    return created.activePageId ?? null
  } catch {
    throw openFailure(presentation.error, {
      kind: 'stage',
      stage: 'create',
      code: 'client_create_rejected'
    })
  }
}

function assertManagedBrowserEnabled(
  availability: ClientCreationActionAvailability,
  presentation: { error: string }
): asserts availability is Extract<ClientCreationActionAvailability, { state: 'enabled' }> {
  if (availability.state !== 'enabled') {
    throw openFailure(presentation.error, {
      kind: 'stage',
      stage: 'route',
      code: 'browser_unavailable'
    })
  }
}

/** Resolves to the page id when the page renders on this desktop, else null. */
export async function openWorkspaceBrowserTab(
  request: OpenWorkspaceBrowserTabRequest
): Promise<string | null> {
  if (request.linkContext?.isCurrentRequest?.() === false) {
    request.onLinkOutcome?.({ status: 'superseded' })
    return null
  }
  const presentation = intentPresentation(request.intent, request.url)
  if (!validateTarget(request.url)) {
    throw openFailure(presentation.error, { kind: 'not-web-link' })
  }
  const state = useAppStore.getState()
  const availability = getClientCreationActionPolicy(state, request.workspaceId)['managed-browser']
  assertManagedBrowserEnabled(availability, presentation)
  const route =
    getFloatingWorkspaceOperationRoute(request.workspaceId) ??
    resolveWorktreeOperationRoute(state, request.workspaceId)
  if (!route) {
    throw openFailure(presentation.error, { kind: 'computer-not-found' })
  }
  const capturedHost = request.linkContext?.linkIntent?.hostId
  if (
    capturedHost &&
    (!route.executionHostId ||
      !createBrowserLinkHostMatcher(
        state,
        request.workspaceId,
        route.executionHostId
      )(capturedHost))
  ) {
    request.onLinkOutcome?.({ status: 'refused' })
    return null
  }
  const environmentId = route.runtimeEnvironmentId?.trim() || null
  const expectedEnvironmentId =
    request.expectedRuntimeEnvironmentId === undefined
      ? null
      : request.expectedRuntimeEnvironmentId.trim()
  const expectedSshConnectionId =
    request.expectedSshConnectionId === undefined ? null : request.expectedSshConnectionId.trim()
  if (expectedEnvironmentId !== null && expectedSshConnectionId !== null) {
    throw openFailure(presentation.error, { kind: 'blocked' })
  }
  const allowSshDeviceBrowser =
    request.allowSshDeviceBrowser === true &&
    state.settings?.openLinksInApp === true &&
    !isLoopbackBrowserUrl(request.url)
  const runtimeOwnerRoute =
    expectedEnvironmentId !== null &&
    isExpectedRuntimeBrowserRoute(
      state,
      availability,
      route,
      request.workspaceId,
      expectedEnvironmentId,
      request.allowClientBrowserFallback
    )
  const sshDeploymentClientRoute =
    expectedEnvironmentId !== null &&
    !runtimeOwnerRoute &&
    isSshDeploymentClientBrowserRoute(
      state,
      availability,
      route,
      request.workspaceId,
      expectedEnvironmentId,
      allowSshDeviceBrowser
    )
  if (expectedEnvironmentId !== null && !runtimeOwnerRoute && !sshDeploymentClientRoute) {
    throw openFailure(presentation.error, { kind: 'blocked' })
  }
  if (
    expectedSshConnectionId !== null &&
    !isExpectedSshBrowserRoute(
      state,
      availability,
      route,
      request.workspaceId,
      expectedSshConnectionId,
      request.allowClientBrowserFallback || allowSshDeviceBrowser
    )
  ) {
    throw openFailure(presentation.error, { kind: 'blocked' })
  }
  const host = parseExecutionHostId(route.executionHostId)
  if (!environmentId) {
    if (!host || host.kind === 'runtime') {
      throw openFailure(presentation.error, { kind: 'computer-not-found' })
    }
    return createClientBrowserTab(state, request, host.id, presentation)
  }
  if (
    route.executionHostId &&
    (!host || (host.kind === 'runtime' && host.environmentId !== environmentId))
  ) {
    throw openFailure(presentation.error, { kind: 'blocked' })
  }
  // Preserve desktop-provider behavior only for opted-in sources and SSH-deployed servers.
  if (
    (expectedEnvironmentId === null ||
      sshDeploymentClientRoute ||
      (request.allowClientBrowserFallback && runtimeOwnerRoute)) &&
    availability.provider === 'local-client'
  ) {
    const localHostId = host && host.kind !== 'runtime' ? host.id : LOCAL_EXECUTION_HOST_ID
    const ownerHostId =
      host?.kind === 'runtime' && route.executionHostId ? route.executionHostId : localHostId
    return createClientBrowserTab(state, request, localHostId, presentation, ownerHostId)
  }
  const destination =
    request.linkContext && route.executionHostId
      ? workspaceBrowserLinkDestination(
          request,
          route.executionHostId,
          environmentId,
          route.executionHostId
        )
      : null
  const placement = destination
    ? prepareRuntimeBrowserLink(request, destination)
    : { status: 'create' as const, groupId: request.targetGroupId }
  if (placement.status !== 'create') {
    request.onLinkOutcome?.(placement)
    return placement.status === 'opened' ? placement.result.browserPageId : null
  }
  const targetGroupId = placement.groupId
  let created = false
  let failure: RuntimeBrowserOpenFailure | undefined
  try {
    created = await createWebRuntimeSessionBrowserTab({
      worktreeId: request.workspaceId,
      environmentId,
      url: request.url,
      ...resolveWebRuntimeBrowserClientTargetGroup(
        state,
        { ...request, targetGroupId, ...(destination ? { split: placement.split } : {}) },
        environmentId
      ),
      ...(destination ? { profileId: destination.sessionProfileId } : {}),
      onFailure: (details) => {
        failure = details
      },
      ...(request.linkContext ? { isCurrentRequest: request.linkContext.isCurrentRequest } : {}),
      ...(destination
        ? {
            onMaterialized: (pageId: string) =>
              request.onLinkOutcome?.(materializedBrowserLinkOutcome(request, destination, pageId))
          }
        : {}),
      ...(request.afterTabId ? { clientAfterTabId: request.afterTabId } : {}),
      // Owner-pinned links need the host tab published before client reconciliation.
      ...(expectedEnvironmentId !== null ? { waitForRegistration: true } : {}),
      ...(request.placementPreference !== undefined
        ? { placementPreference: request.placementPreference }
        : {}),
      // Why: the tab is opened from this workspace's tab bar, so surface that
      // workspace — otherwise a background worktree looks like nothing happened.
      ...(request.focusOnCreate !== undefined ? { focusOnCreate: request.focusOnCreate } : {}),
      selectWorktree: request.selectWorktree !== false,
      stagedTitle: presentation.title,
      stagedFocusAddressBar: false,
      failureLogMode: 'operation-only'
    })
  } catch (error) {
    throw openFailure(presentation.error, {
      kind: 'stage',
      ...(failure ?? { stage: 'prepare', code: browserCreateFailureCode(error) })
    })
  }
  if (!created) {
    throw openFailure(presentation.error, {
      kind: 'stage',
      ...(failure ?? { stage: 'prepare', code: 'runtime_unavailable' })
    })
  }
  return null
}

/** Detailed link results are additive to the generic page-id contract. */
export async function openWorkspaceBrowserTabForLink(
  request: OpenWorkspaceBrowserTabRequest & { linkContext: BrowserLinkOpenContext }
): Promise<BrowserOpenOutcome> {
  let outcome: BrowserOpenOutcome = { status: 'failed' }
  try {
    await openWorkspaceBrowserTab({
      ...request,
      onLinkOutcome: (result) => {
        outcome = result
      }
    })
  } catch (error) {
    if (request.linkContext.isCurrentRequest?.() === false) {
      return { status: 'superseded' }
    }
    return error instanceof BrowserOpenFailure
      ? { status: 'failed', failure: error.details }
      : { status: 'failed' }
  }
  return outcome
}
