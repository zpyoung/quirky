import {
  isRemoteLoopbackHttpLink,
  localhostLabelRouteForHttpLink,
  openLabeledLocalhostLink,
  openOwnedSystemHttpLink,
  type LocalhostLinkRepo,
  type LocalhostLinkProject,
  type LocalhostLinkWorktree
} from './http-link-localhost-route'
import type { WorkspacePortScanResult } from '../../../shared/workspace-ports'
import { isLoopbackBrowserUrl } from '../../../shared/loopback-browser-url'

import type { BrowserLinkOpenContext } from './browser-link-destination'
import type { LinkOpenIntent, LinkSourceState } from './link-open-intent'
import { captureLinkOpenIntent, canOpenLinkInSourceGroup } from './link-open-intent'
import type { AppState } from '@/store/types'
import { showBrowserOpenFailure } from './workspace-browser-tab-presentation'
import { isFloatingWorkspaceId } from '../../../shared/floating-workspace-worktree'
import type { GlobalSettings } from '../../../shared/global-settings-types'
import type { ExecutionHostId } from '../../../shared/execution-host'
import { reselectWorkspaceKeepingHost } from './active-workspace-host'
import {
  captureBrowserLinkReveal,
  type BrowserLinkSelectionSubscriber
} from './browser-link-reveal'
import {
  isHttpLinkBackgroundOpen,
  openLocalHttpLinkTab,
  prepareRemoteHttpLinkTab,
  type HttpLinkBrowserRequestFields,
  type HttpLinkBrowserTabState
} from './http-link-browser-placement'

export type OpenHttpLinkOptions = {
  worktreeId?: string | null
  /** Opt-in for routing a remote-owned source through its managed browser. */
  allowRemoteInApp?: boolean
  /** Preserve a remote document's desktop browser provider for non-loopback links. */
  allowClientBrowserFallback?: boolean
  /** Unconditional: always use the system browser regardless of settings. */
  forceSystemBrowser?: boolean
  /** Unconditional for local sources: open inside Quirky regardless of settings. */
  forceInApp?: boolean
  /** The Shift escape-hatch modifier was held; resolveModifierRouting decides what it means. */
  modifierHeld?: boolean
  sourceOwner?: HttpLinkSourceOwner
  linkContext?: BrowserLinkOpenContext
}

export type HttpLinkSourceOwner =
  | { kind: 'local' }
  | { kind: 'runtime'; runtimeEnvironmentId: string }
  | { kind: 'ssh'; connectionId: string }
  | { kind: 'unknown' }

export type HttpLinkStoreState = HttpLinkBrowserTabState & {
  unifiedTabsByWorktree?: LinkSourceState['unifiedTabsByWorktree']
  groupsByWorktree?: AppState['groupsByWorktree']
  layoutByWorktree?: AppState['layoutByWorktree']
  settings?: Partial<
    Pick<
      GlobalSettings,
      | 'openLinksInAppInBackground'
      | 'openLinksInApp'
      | 'openLinksInAppModifierInverts'
      | 'activeRuntimeEnvironmentId'
      | 'localhostWorktreeLabelsEnabled'
    >
  > | null
  setActiveWorktree: (worktreeId: string, executionHostId?: ExecutionHostId) => void
  activeWorktreeId?: string | null
  activeWorkspaceExecutionHostId?: ExecutionHostId | null
  repos?: readonly LocalhostLinkRepo[]
  projects?: readonly LocalhostLinkProject[]
  worktreesByRepo?: Record<string, LocalhostLinkWorktree[]>
  allWorktrees?: () => LocalhostLinkWorktree[]
  workspacePortScan?: { result: WorkspacePortScanResult } | null
  workspacePortScansByKey?: Record<string, WorkspacePortScanResult>
}

export type HttpLinkGroupActionRequest = {
  workspaceId: string
  sourceTabId?: string | null
  url?: string
  sourceOwner?: HttpLinkSourceOwner
}
let groupActionAvailability: ((request: HttpLinkGroupActionRequest) => boolean) | null = null
export function registerHttpLinkGroupActionAvailability(
  check: (request: HttpLinkGroupActionRequest) => boolean
): void {
  groupActionAvailability = check
}

type StoreAccessor = () => HttpLinkStoreState

type WorkspaceHttpLinkBrowserRequest = HttpLinkBrowserRequestFields & {
  workspaceId: string
  url: string
  intent: { kind: 'url' }
  linkContext?: BrowserLinkOpenContext
  expectedRuntimeEnvironmentId?: string
  expectedSshConnectionId?: string
  allowClientBrowserFallback?: boolean
  allowSshDeviceBrowser?: boolean
}

/** Resolves to the page id when the page renders on this desktop, else null. */
type WorkspaceHttpLinkBrowserOpener = (
  request: WorkspaceHttpLinkBrowserRequest
) => Promise<string | null | void>

// Why: store access is injected via registerHttpLinkStoreAccessor rather than
// a direct `import '@/store'` to avoid a circular import — store/slices/editor.ts
// imports this module, and '@/store' transitively imports editor.ts. Without
// the break, several renderer test files that load this module first see
// `createEditorSlice` as undefined at store/index.ts initialization.
let storeAccessor: StoreAccessor | null = null
let storeSubscriber: BrowserLinkSelectionSubscriber | undefined
let workspaceHttpLinkBrowserOpener: WorkspaceHttpLinkBrowserOpener | null = null

export function registerHttpLinkStoreAccessor(
  fn: StoreAccessor,
  subscribe?: BrowserLinkSelectionSubscriber
): void {
  storeAccessor = fn
  storeSubscriber = subscribe
}

export function registerWorkspaceHttpLinkBrowserOpener(
  fn: WorkspaceHttpLinkBrowserOpener | null
): void {
  workspaceHttpLinkBrowserOpener = fn
}

export function captureHttpLinkIntent(
  workspaceId: string,
  sourceTabId?: string | null,
  explicitSourceGroup = false
): LinkOpenIntent | null {
  const state = storeAccessor?.()
  return state
    ? captureLinkOpenIntent(state, workspaceId, sourceTabId, { explicitSourceGroup })
    : null
}

export function canHttpLinkOpenInSourceGroup(
  workspaceId: string,
  sourceTabId?: string | null,
  url?: string,
  sourceOwner?: HttpLinkSourceOwner
): boolean {
  const state = storeAccessor?.()
  if (
    groupActionAvailability &&
    !groupActionAvailability({ workspaceId, sourceTabId, url, sourceOwner })
  ) {
    return false
  }
  return state ? canOpenLinkInSourceGroup(state, workspaceId, sourceTabId) : false
}

// Route only external http(s); file/markdown targets stay with resolveMarkdownLinkTarget. Modifier-held resolves the user’s Shift choice; forceSystemBrowser is unconditional.
/** Shift traditionally forces system browser; the inversion setting instead chooses the other destination when system is already default. */
function resolveModifierRouting(
  modifierHeld: boolean,
  openLinksInApp: boolean,
  modifierInverts: boolean
): { wantsQuirky: boolean; wantsSystemBrowser: boolean } {
  if (!modifierHeld) {
    return { wantsQuirky: false, wantsSystemBrowser: false }
  }
  if (!modifierInverts) {
    return { wantsQuirky: false, wantsSystemBrowser: true }
  }
  return { wantsQuirky: !openLinksInApp, wantsSystemBrowser: openLinksInApp }
}

/** Opens an address already resolved for the system browser. */
export async function openSystemHttpLink(url: string): Promise<void> {
  await window.api.shell.openUrl(url)
}

export async function openSystemHttpLinkWithFeedback(url: string): Promise<void> {
  try {
    await openSystemHttpLink(url)
  } catch {
    showBrowserOpenFailure(null)
  }
}

export function openHttpLink(url: string, opts: OpenHttpLinkOptions = {}): void {
  // Ownerless legacy callers retain their default-server classification without asserting an owner.
  const ownerlessRemoteActive =
    !opts.sourceOwner && Boolean(storeAccessor?.()?.settings?.activeRuntimeEnvironmentId?.trim())
  executeHttpLink(url, opts, ownerlessRemoteActive)
}

export function openOwnedHttpLink(
  url: string,
  opts: OpenHttpLinkOptions & { sourceOwner: HttpLinkSourceOwner }
): void {
  executeHttpLink(url, opts, false)
}

function executeHttpLink(
  url: string,
  opts: OpenHttpLinkOptions,
  remoteRuntimeActive: boolean
): void {
  if (opts.linkContext?.isCurrentRequest?.() === false) {
    return
  }
  const { worktreeId, allowRemoteInApp, forceSystemBrowser, forceInApp, sourceOwner } = opts
  if (sourceOwner?.kind === 'unknown') {
    return
  }
  const state = storeAccessor?.()
  const effectiveSourceOwner = sourceOwner
  const sourceIsLocal = effectiveSourceOwner
    ? effectiveSourceOwner.kind === 'local'
    : !remoteRuntimeActive
  const useLegacyLocalProjection = !sourceOwner && sourceIsLocal
  const openLinksInApp = state?.settings?.openLinksInApp === true
  // Why: a remote loopback URL only resolves in its owner's Quirky browser; a desktop fallback tab would load this machine.
  const prefersQuirky =
    openLinksInApp ||
    (allowRemoteInApp === true && isRemoteLoopbackHttpLink(url, effectiveSourceOwner, worktreeId))
  const modifier = resolveModifierRouting(
    Boolean(opts.modifierHeld),
    prefersQuirky,
    state?.settings?.openLinksInAppModifierInverts === true
  )
  const wantsQuirky =
    !forceSystemBrowser &&
    !modifier.wantsSystemBrowser &&
    Boolean(worktreeId) &&
    (forceInApp || prefersQuirky || modifier.wantsQuirky)

  if (
    wantsQuirky &&
    allowRemoteInApp &&
    worktreeId &&
    (effectiveSourceOwner?.kind === 'runtime' ||
      effectiveSourceOwner?.kind === 'ssh' ||
      (!effectiveSourceOwner && remoteRuntimeActive))
  ) {
    if (workspaceHttpLinkBrowserOpener && state) {
      const fields = prepareRemoteHttpLinkTab(state, worktreeId)
      const reveal = captureBrowserLinkReveal(
        () => storeAccessor?.() ?? state,
        storeSubscriber,
        opts.linkContext?.canReveal
      )
      void workspaceHttpLinkBrowserOpener({
        workspaceId: worktreeId,
        url,
        intent: { kind: 'url' },
        ...fields,
        linkContext: { linkIntent: null, ...opts.linkContext, canReveal: reveal.canReveal },
        ...(opts.allowClientBrowserFallback && !isLoopbackBrowserUrl(url)
          ? { allowClientBrowserFallback: true }
          : {}),
        ...(openLinksInApp &&
        !isLoopbackBrowserUrl(url) &&
        !opts.linkContext?.linkIntent?.targetGroupId
          ? { allowSshDeviceBrowser: true }
          : {}),
        ...(effectiveSourceOwner?.kind === 'runtime'
          ? { expectedRuntimeEnvironmentId: effectiveSourceOwner.runtimeEnvironmentId }
          : effectiveSourceOwner?.kind === 'ssh'
            ? { expectedSshConnectionId: effectiveSourceOwner.connectionId }
            : {})
      })
        .catch((error: unknown) => {
          if (opts.linkContext?.isCurrentRequest?.() !== false) {
            showBrowserOpenFailure(error)
          }
        })
        .finally(reveal.dispose)
    }
    return
  }

  if (wantsQuirky && sourceIsLocal && worktreeId && state) {
    const getState = () => storeAccessor?.() ?? state
    const reveal = captureBrowserLinkReveal(getState, storeSubscriber, opts.linkContext?.canReveal)
    const openLocal = (chosenUrl: string): void => {
      if (opts.linkContext?.isCurrentRequest?.() === false) {
        reveal.dispose()
        return
      }
      if (workspaceHttpLinkBrowserOpener) {
        void workspaceHttpLinkBrowserOpener({
          workspaceId: worktreeId,
          url: chosenUrl,
          intent: { kind: 'url' },
          linkContext: { linkIntent: null, ...opts.linkContext, canReveal: reveal.canReveal },
          ...(isHttpLinkBackgroundOpen(state)
            ? { focusOnCreate: false, selectWorktree: false }
            : {})
        })
          .catch((error: unknown) => {
            if (opts.linkContext?.isCurrentRequest?.() !== false) {
              showBrowserOpenFailure(error)
            }
          })
          .finally(reveal.dispose)
        return
      }
      const activate = !isHttpLinkBackgroundOpen(state) && reveal.canReveal()
      reveal.dispose()
      if (activate && !isFloatingWorkspaceId(worktreeId)) {
        reselectWorkspaceKeepingHost(state, worktreeId)
      }
      openLocalHttpLinkTab(getState(), worktreeId, chosenUrl, undefined, activate)
    }
    const localhostRoute = localhostLabelRouteForHttpLink(
      url,
      state,
      sourceOwner,
      useLegacyLocalProjection
    )
    if (!localhostRoute) {
      openLocal(url)
      return
    }
    void openLabeledLocalhostLink(url, localhostRoute, openLocal)
    return
  }

  const localhostRoute = state
    ? localhostLabelRouteForHttpLink(url, state, sourceOwner, useLegacyLocalProjection)
    : null
  if (!localhostRoute) {
    openOwnedSystemHttpLink(url, effectiveSourceOwner, worktreeId, openSystemHttpLinkWithFeedback)
    return
  }
  void openLabeledLocalhostLink(url, localhostRoute, (labeledUrl) => {
    if (opts.linkContext?.isCurrentRequest?.() === false) {
      return
    }
    void openSystemHttpLinkWithFeedback(labeledUrl)
  })
}

export async function resolveLocalhostHttpLinkDisplayUrl(
  url: string,
  sourceOwner: HttpLinkSourceOwner
): Promise<string | null> {
  const state = storeAccessor?.()
  if (!state) {
    return null
  }
  // Why: the hover label must resolve the same route the click will take, or a
  // remote pane's loopback URL gets shown with a local worktree's label.
  const localhostRoute = localhostLabelRouteForHttpLink(url, state, sourceOwner)
  if (!localhostRoute) {
    return null
  }
  try {
    const result = await window.api.localhostWorktreeLabels.register(localhostRoute)
    return result.url
  } catch {
    return null
  }
}
