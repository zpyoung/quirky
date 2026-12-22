import {
  BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_GRAB_V2_RUNTIME_CAPABILITY,
  BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY
} from '../../shared/browser-runtime-capabilities'
import type { WorkspaceCleanupRun } from '../../shared/workspace-cleanup-run'
import { QuirkyRuntimeWithGetRuntimeId } from './workspaces/session-hosts/get-runtime-id'
import type { PortBlockMirrorChange } from '../ports/workspace-port-block-assignment'
import type { RuntimeDegradation, RuntimeStatus } from '../../shared/runtime-types'
import {
  runtimeBrowserCommandsFactoryIsHeadless,
  runtimeBrowserCommandsFactorySupportsEngineCapability,
  runtimeBrowserCommandsFactorySupportsClientHosting,
  runtimeBrowserEngineIdentity,
  runtimeBrowserUnavailableCause
} from './runtime-browser-commands-factory'
import { isBrowserIdentityModeStoreInitialized } from '../browser/browser-identity-mode-store'
import { browserSidecarIdentityRecordOverride } from '../browser/browser-identity-mode-record'
import { BROWSER_SIDECAR_IDENTITY_CAPABILITY } from '../../shared/browser-sidecar-lifetime'
import { servesLocalWslMigrationSource } from '../quirkyd/quirkyd-migration-wsl-destination'
import { QUIRKYD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY } from '../../shared/quirkyd-runtime-capabilities'
import { advertisedQuirkydMigrationBlobCapabilities } from '../../shared/quirkyd-migration/quirkyd-migration-blob-transfer'
import type { RuntimeCapability } from '../../shared/protocol-version'
import { isRemoteServerUpdaterConfigured } from './remote-server-updater'
import { REMOTE_SERVER_UPDATE_CAPABILITY } from '../../shared/remote-server-update'
import { USAGE_CREDENTIALS_RUNTIME_CAPABILITY } from '../../shared/account-runtime-capabilities'
import { mercuryToolsCapabilities } from '../mercury-tools/mercury-tools-capability'
import {
  BROWSER_CERTIFICATE_TRUST_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
  BROWSER_GRAB_RUNTIME_CAPABILITY,
  BROWSER_VIEWER_FILES_RUNTIME_CAPABILITY,
  BROWSER_STREAMED_PAGE_PROMPTS_RUNTIME_CAPABILITY,
  BROWSER_HEADLESS_RUNTIME_CAPABILITY,
  BROWSER_STOP_HARD_RELOAD_RUNTIME_CAPABILITY,
  BROWSER_TAB_HISTORY_STATE_RUNTIME_CAPABILITY,
  BROWSER_IDENTITY_RUNTIME_CAPABILITY,
  BROWSER_PAGE_ZOOM_RUNTIME_CAPABILITY,
  BROWSER_SITE_DISPLAY_RUNTIME_CAPABILITY,
  BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY,
  BROWSER_AUDIO_MUTE_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY,
  MANAGED_SERVER_RUNTIME_CAPABILITY,
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  REMOTE_RUNTIME_SHARED_CONTROL_CAPABILITY,
  RUNTIME_CAPABILITIES,
  RUNTIME_PROTOCOL_VERSION,
  SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY,
  TERMINAL_PROMPT_DELIVERY_RUNTIME_CAPABILITY,
  TERMINAL_PAIRED_PARKING_RUNTIME_CAPABILITY
} from '../../shared/protocol-version'
import type { TerminalLimitStatus, TerminalLimitUpdate } from '../../shared/terminal-limit-policy'
import {
  BROWSER_UNAVAILABLE_ERROR_CODE,
  browserUnavailableMessage
} from '../../shared/runtime-types'
import { MOBILE_WEB_BUNDLE_CAPABILITY } from '../../shared/mobile-web-bundle/mobile-web-bundle-capability'
import { loadBundledMobileWebBundle } from './bundled-mobile-web-bundle'
import { runtimeTerminalDegradation } from './native-terminal-availability'
import type { RuntimeWorktreeLifecycleEvent } from './quirky-runtime-core'
import { WORKTREE_CREATE_RESULT_TTL_MS } from './quirky-runtime-core'
import type { RuntimePtyController } from './runtime-pty-controller-contract'
import type {
  AutomaticWorkResumeOutcome,
  AutomaticWorkStatus
} from '../../shared/host-spawn-admission'
import type { PluginApprovalDialogRequest, RuntimeNotifier } from './runtime-notifier-contract'
import type {
  AutomationsChangedPayload,
  RuntimeClientEvent
} from '../../shared/runtime-client-events'
import { parsePaneKey } from '../../shared/stable-pane-id'
import { wakeFolderRepoGitUpgradeWatch } from '../ipc/folder-repo-git-upgrade-wake'
import { runWorktreeChangeInvalidators } from '../ipc/worktree-change-invalidators'
import { MACHINE_NAME_PUBLISH_WAIT_MS } from './runtime-machine-name'
import { getManagedServerActions } from './managed-server-actions-registry'
import type { WorktreeSortOrderUpdate } from '../../shared/worktree/sort-order-update'
import { isDesktopBrowserBridgeHostEnabled } from './desktop-browser-bridge/desktop-browser-bridge-registry'
import { DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY } from '../../shared/desktop-browser-bridge-protocol'
import { mainOwnedStateRuntimeCapabilities } from './main-owned-state-runtime-capabilities'
import { avatarRuntimeCapabilities } from '../avatar/avatar-runtime-capability'
import { botsCapabilities } from '../bots/bot-capability'
import { mercuryProfilesCapabilities } from '../mercury/mercury-profiles-host'
import { mercuryChangesCapabilities } from '../mercury-tools/mercury-changes-capability'
import { mercuryLearningCapabilities } from '../mercury-learning/mercury-learning-capability'
import { MOBILE_HOST_UPDATES_ALLOWED_RUNTIME_CAPABILITY } from '../../shared/mobile-runtime-capabilities'
import { ISSUE_WORKFLOWS_RUNTIME_CAPABILITY } from '../../shared/issues/workflows/workflow-capability'

type RuntimeStatusHost = {
  getAvailableAuthoritativeWindow(): unknown
  getUsageRateLimits(): unknown
  getIssueWorkflowEngine(): unknown
  getRecordedTerminalSleepHandles(
    ptyIds: Iterable<string>,
    terminalHandlesByPtyId: Readonly<Record<string, readonly string[]>>
  ): string[]
}

function supportsDurableTerminalPromptDelivery(): boolean {
  if (typeof process.getBuiltinModule !== 'function') {
    return false
  }
  try {
    return process.getBuiltinModule('node:sqlite') !== undefined
  } catch {
    return false
  }
}

export abstract class QuirkyRuntimeWithGetStatus extends QuirkyRuntimeWithGetRuntimeId {
  private asRuntimeStatusHost(): RuntimeStatusHost {
    return this as unknown as RuntimeStatusHost
  }

  getStatus(): RuntimeStatus {
    // Why: browser panes need a backend that can create and stream a page. A
    // desktop renderer provides one via <webview>; a headless serve provides one
    // via the offscreen backend. Either way the same browser.screencast.v1 path
    // works, so advertise it when either is present. browser.headless.v1
    // additionally tells clients this host owns browser pages with no renderer,
    // so they must not fall back to a local desktop browser tab.
    const statusHost = this.asRuntimeStatusHost()
    const hasRenderer = Boolean(statusHost.getAvailableAuthoritativeWindow())
    const hasOffscreen = !hasRenderer && Boolean(this.offscreenBrowserBackend)
    const hasHeadlessCommands = runtimeBrowserCommandsFactoryIsHeadless()
    const canBrowse = hasRenderer || hasOffscreen
    const canHostClientPages = runtimeBrowserCommandsFactorySupportsClientHosting()
    // TEMPORARY: nothing on this host reads it any more. Clients older than this build keep
    // re-probing their WSL capabilities until it is true, so it is published for one
    // compatibility window and then removed.
    const capabilities: RuntimeCapability[] = RUNTIME_CAPABILITIES.filter(
      (capability) =>
        // The browser engine (a quirkyd's sidecar app may be older) holds the profiles these clear.
        ((capability !== BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY &&
          capability !== BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY) ||
          runtimeBrowserCommandsFactorySupportsEngineCapability(capability)) &&
        (capability !== 'browser.screencast.v1' || canBrowse) &&
        ((capability !== BROWSER_STOP_HARD_RELOAD_RUNTIME_CAPABILITY &&
          capability !== BROWSER_PAGE_ZOOM_RUNTIME_CAPABILITY &&
          capability !== BROWSER_SITE_DISPLAY_RUNTIME_CAPABILITY &&
          capability !== BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY &&
          capability !== BROWSER_AUDIO_MUTE_RUNTIME_CAPABILITY &&
          capability !== BROWSER_TAB_HISTORY_STATE_RUNTIME_CAPABILITY) ||
          canBrowse) &&
        (capability !== BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY || canHostClientPages) &&
        (capability !== BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY ||
          canBrowse ||
          hasHeadlessCommands ||
          canHostClientPages) &&
        // Why: the nested-runtime E2E needs a real legacy transport without maintaining an old binary fixture.
        (process.env.QUIRKY_E2E_DISABLE_RUNTIME_SHARED_CONTROL !== '1' ||
          capability !== REMOTE_RUNTIME_SHARED_CONTROL_CAPABILITY) &&
        (process.env.QUIRKY_E2E_DISABLE_PAIRED_TERMINAL_PARKING !== '1' ||
          capability !== TERMINAL_PAIRED_PARKING_RUNTIME_CAPABILITY) &&
        (process.env.QUIRKY_E2E_DISABLE_AUTHORITATIVE_SESSION_TABS_INVENTORY !== '1' ||
          capability !== SESSION_TABS_AUTHORITATIVE_INVENTORY_RUNTIME_CAPABILITY) &&
        (capability !== TERMINAL_PROMPT_DELIVERY_RUNTIME_CAPABILITY ||
          supportsDurableTerminalPromptDelivery()) &&
        (capability !== REMOTE_SERVER_UPDATE_CAPABILITY || isRemoteServerUpdaterConfigured()) &&
        (capability !== MOBILE_HOST_UPDATES_ALLOWED_RUNTIME_CAPABILITY ||
          this.store?.getSettings?.().allowPairedPhoneUpdates === true) &&
        // Why: only a host with its own usage poller reads keys saved through these methods.
        (capability !== USAGE_CREDENTIALS_RUNTIME_CAPABILITY ||
          statusHost.getUsageRateLimits() !== null) &&
        // Why: the engine exists only when the issue store opened, and the methods need it.
        (capability !== ISSUE_WORKFLOWS_RUNTIME_CAPABILITY ||
          statusHost.getIssueWorkflowEngine() !== null)
    )
    if (hasOffscreen || hasHeadlessCommands) {
      capabilities.push(BROWSER_HEADLESS_RUNTIME_CAPABILITY)
    }
    const hasLocalIdentity = isBrowserIdentityModeStoreInitialized()
    if (hasLocalIdentity || runtimeBrowserEngineIdentity()) {
      capabilities.push(BROWSER_IDENTITY_RUNTIME_CAPABILITY)
    }
    if (hasLocalIdentity && browserSidecarIdentityRecordOverride()) {
      capabilities.push(BROWSER_SIDECAR_IDENTITY_CAPABILITY)
    }
    // Why not static: only the quirkyd inside a distro can receive that distro's projects.
    if (servesLocalWslMigrationSource()) {
      capabilities.push(QUIRKYD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY)
    }
    // Why not static: a blob kind is advertised only once this build installs it, since an
    // unadvertised kind is refused by the sender rather than staged and silently never applied.
    capabilities.push(...advertisedQuirkydMigrationBlobCapabilities())
    // Both features act on a guest that this runtime itself renders.
    if (canBrowse) {
      capabilities.push(
        BROWSER_CERTIFICATE_TRUST_RUNTIME_CAPABILITY,
        BROWSER_GRAB_RUNTIME_CAPABILITY,
        BROWSER_VIEWER_FILES_RUNTIME_CAPABILITY,
        BROWSER_STREAMED_PAGE_PROMPTS_RUNTIME_CAPABILITY,
        BROWSER_GRAB_V2_RUNTIME_CAPABILITY
      )
    }
    if (getManagedServerActions()) {
      capabilities.push(MANAGED_SERVER_RUNTIME_CAPABILITY)
    }
    if (isDesktopBrowserBridgeHostEnabled()) {
      capabilities.push(DESKTOP_BROWSER_BRIDGE_RUNTIME_CAPABILITY)
    }
    capabilities.push(...mainOwnedStateRuntimeCapabilities())
    capabilities.push(...mercuryToolsCapabilities())
    // Why not static: only a desktop host runs the avatar; `quirky serve` and paired hosts never do.
    capabilities.push(...avatarRuntimeCapabilities())
    capabilities.push(...botsCapabilities())
    capabilities.push(...mercuryProfilesCapabilities())
    capabilities.push(...mercuryChangesCapabilities())
    capabilities.push(...mercuryLearningCapabilities())
    // Why not a static capability: dev trees and `quirky serve` installs may carry no
    // out/mobile-web, and advertising a bundle this install cannot produce would promise a
    // download that only ever answers mobile_web_bundle_unavailable.
    if (loadBundledMobileWebBundle()) {
      capabilities.push(MOBILE_WEB_BUNDLE_CAPABILITY)
    }
    // Why the cause and not one fixed sentence: the operator can only act on the reason
    // that actually applies, and a host that says "set QUIRKY_BROWSER_EXECUTABLE" to someone
    // who already set it sends them to fix a thing that is not broken.
    const cause = canBrowse || hasHeadlessCommands ? null : runtimeBrowserUnavailableCause()
    const degradations: RuntimeDegradation[] = cause
      ? [
          {
            code: BROWSER_UNAVAILABLE_ERROR_CODE,
            capability: BROWSER_HEADLESS_RUNTIME_CAPABILITY,
            message: browserUnavailableMessage(cause.reason, cause.detail),
            reason: cause.reason,
            ...(cause.detail ? { detail: cause.detail } : {})
          }
        ]
      : []
    const terminalDegradation = runtimeTerminalDegradation()
    if (terminalDegradation) {
      degradations.push(terminalDegradation)
    }
    return {
      runtimeId: this.runtimeId,
      rendererGraphEpoch: this.rendererGraphEpoch,
      graphStatus: this.graphStatus,
      authoritativeWindowId: this.authoritativeWindowId,
      desktopWindowStatus: hasRenderer ? 'available' : this.getDesktopWindowStatusFn(),
      liveTabCount: this.tabs.size,
      liveLeafCount: this.leaves.size,
      runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
      minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
      // Why: headless quirky serve cannot create/stream BrowserViews, so clients
      // must not treat browser panes as supported just because runtime RPC is up.
      capabilities,
      ...(degradations.length > 0 ? { degradations } : {}),
      worktreeCreateIdempotency: { dedupeTtlMs: WORKTREE_CREATE_RESULT_TTL_MS },
      hostPlatform: process.platform,
      machineName: this.readMachineName(),
      terminalWindowsShell: this.store?.getSettings?.().terminalWindowsShell ?? null,
      floatingWorkspaceEnabled: this.store?.getSettings?.().floatingTerminalEnabled !== false,
      protocolVersion: RUNTIME_PROTOCOL_VERSION,
      minCompatibleMobileVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
    }
  }

  /** The name status publishes: the configured override, else the detected one. */
  readMachineName(): string {
    return this.machineName.read()
  }

  /**
   * Waits for the machine-name lookup up to the publish budget. A status read leaks the bare
   * hostname only while a slow lookup is still running; the next read carries what it found.
   */
  machineNameReady(): Promise<void> {
    return this.machineName.readyWithin(MACHINE_NAME_PUBLISH_WAIT_MS)
  }

  setPtyController(controller: RuntimePtyController | null): void {
    // Why: CLI terminal writes must go through the main-owned PTY registry
    // instead of tunneling back through renderer IPC, or live handles could
    // drift from the process they are supposed to control during reloads.
    this.ptyController = controller
  }

  /** Null when the local terminal owner has no fork gate (in-process fallback, older daemon). */
  async getAutomaticWorkStatus(): Promise<AutomaticWorkStatus | null> {
    return (await this.ptyController?.getAutomaticWorkStatus?.()) ?? null
  }

  async resumeAutomaticWork(): Promise<AutomaticWorkResumeOutcome> {
    return (await this.ptyController?.resumeAutomaticWork?.()) ?? null
  }

  async terminalLimit(update?: TerminalLimitUpdate): Promise<TerminalLimitStatus | null> {
    return (await this.ptyController?.terminalLimit?.(update)) ?? null
  }

  setNotifier(notifier: RuntimeNotifier | null): void {
    this.notifier = notifier
    if (notifier) {
      this.repositoryForkBackfill.start()
    }
  }

  protected countTerminalSideEffectConsumingClientEventListeners(): number {
    return this.clientEvents.countTerminalSideEffectConsumers()
  }

  getTerminalSleepClientEventSnapshot(): RuntimeClientEvent[] {
    const statusHost = this.asRuntimeStatusHost()
    const events: RuntimeClientEvent[] = []
    const sleepStates = [...this.terminalSleepStateByHostWorktree.values()].sort((a, b) =>
      a.worktreeId.localeCompare(b.worktreeId)
    )
    for (const state of sleepStates) {
      const committedPtyIds = new Set(state.ptyIds)
      if (state.phase === 'stopping') {
        const pendingPtyIds = Object.keys(state.terminalHandlesByPtyId)
          .filter((ptyId) => !committedPtyIds.has(ptyId))
          .sort()
        if (pendingPtyIds.length > 0) {
          events.push({
            type: 'worktreeTerminalSleepState',
            worktreeId: state.worktreeId,
            generation: state.generation,
            phase: 'started',
            ptyIds: pendingPtyIds,
            terminalHandles: statusHost.getRecordedTerminalSleepHandles(
              pendingPtyIds,
              state.terminalHandlesByPtyId
            )
          })
        }
      }
      if (state.ptyIds.length > 0) {
        events.push({
          type: 'worktreeTerminalSleepState',
          worktreeId: state.worktreeId,
          generation: state.generation,
          phase: 'committed',
          ptyIds: [...state.ptyIds].sort(),
          terminalHandles: statusHost.getRecordedTerminalSleepHandles(
            state.ptyIds,
            state.terminalHandlesByPtyId
          )
        })
      }
    }
    return events
  }

  protected resolveNativeChatLaunchDraftOwner(
    handle: string
  ): { tabId: string; worktreeId: string } | null {
    const record = this.handles.get(handle)
    if (!record) {
      return null
    }
    if (!record.tabId.startsWith('pty:')) {
      return { tabId: record.tabId, worktreeId: record.worktreeId }
    }
    const pty = record.ptyId ? this.ptysById.get(record.ptyId) : null
    const tabId =
      pty?.tabId && !pty.tabId.startsWith('pty:')
        ? pty.tabId
        : parsePaneKey(pty?.paneKey ?? '')?.tabId
    if (!pty || !tabId || tabId.startsWith('pty:')) {
      return null
    }
    return { tabId, worktreeId: pty.worktreeId }
  }

  notifyWorktreesChanged(
    repoId: string,
    options?: {
      invalidateGitScans?: boolean
      sortOrderOnly?: boolean
      sortOrders?: WorktreeSortOrderUpdate[]
      originWebContentsId?: number
    }
  ): void {
    // Headless hosts invalidate here unless only metadata changed.
    if (options?.invalidateGitScans !== false) {
      runWorktreeChangeInvalidators(repoId)
    }
    if (options) {
      const { sortOrders: _sortOrders, ...notifierOptions } = options
      this.notifier?.worktreesChanged(repoId, undefined, notifierOptions)
    } else {
      this.notifier?.worktreesChanged(repoId)
    }
    this.emitClientEvent({
      type: 'worktreesChanged',
      repoId,
      ...(options?.sortOrderOnly === true ? { sortOrderOnly: true } : {}),
      ...(options?.sortOrderOnly === true && options.sortOrders
        ? { sortOrders: options.sortOrders }
        : {})
    })
  }

  /** Detail-level worktree lifecycle tap (plugin event bus). The coarse
   *  worktreesChanged client event carries only repoId, which is not enough
   *  for subscribers that need the affected worktree's identity.
   *  Removal payloads carry no branch: the removal target resolves before
   *  the git worktree is torn down and only pins id + path. */
  onWorktreeLifecycle(listener: (event: RuntimeWorktreeLifecycleEvent) => void): () => void {
    return this.worktreeLifecycleEvents.on(listener)
  }

  protected emitWorktreeLifecycle(event: RuntimeWorktreeLifecycleEvent): void {
    this.worktreeLifecycleEvents.emit(event)
  }

  /** A lazy port-block assignment wrote the mirror, so the renderer's row must refetch. */
  notifyWorkspacePortBlockMirrored(change: PortBlockMirrorChange): void {
    if (change.kind === 'folder') {
      this.notifyReposChanged()
      return
    }
    this.notifyWorktreesChanged(change.repoId, { invalidateGitScans: false })
  }

  protected notifyReposChanged(): void {
    wakeFolderRepoGitUpgradeWatch()
    this.notifier?.reposChanged()
    this.emitClientEvent({ type: 'reposChanged' })
    // Why: automation owners are projected from projects, so open lists must re-read them.
    this.notifyAutomationsChanged({ reason: 'definition' })
  }

  // Why: automation writes land in the automation service and IPC handlers, so
  // like SSH state they need a public entry point onto the client-event stream.
  // Old clients drop the unknown event type; nothing is negotiated for it.
  notifyAutomationsChanged(payload: AutomationsChangedPayload = {}): void {
    this.notifier?.automationsChanged?.(payload)
    this.emitClientEvent({ type: 'automationsChanged', ...payload })
  }

  notifyMcpServersChanged(): void {
    this.notifier?.mcpServersChanged?.()
    this.emitClientEvent({ type: 'mcpServersChanged' })
  }

  // Off until a host says otherwise: an agent's shell reaches the same socket as a person's, so a
  // host that can't tell what it is decides nothing.
  private decidesPluginApprovalsHeadless = false
  private pendingPluginApproval: PluginApprovalDialogRequest | null = null

  /** For `quirkyd` and `quirky serve` only: their CLI may decide plugin approvals while no window
   *  is open. */
  declarePluginApprovalsHeadless(): void {
    this.decidesPluginApprovalsHeadless = true
  }

  /** False only when the caller may decide here. Otherwise the request waits until a window's
   *  renderer takes it, and no window is opened, shown or focused for it. */
  openPluginApproval(request: PluginApprovalDialogRequest): boolean {
    if (this.decidesPluginApprovalsHeadless && !this.notifier) {
      return false
    }
    this.pendingPluginApproval = request
    this.notifier?.openPluginApproval?.(request)
    return true
  }

  takePendingPluginApproval(): PluginApprovalDialogRequest | null {
    const request = this.pendingPluginApproval
    this.pendingPluginApproval = null
    return request
  }

  /** The workspace cleanup runner finished a run; clients may toast the summary. */
  notifyWorkspaceCleanupRunFinished(run: Omit<WorkspaceCleanupRun, 'rows'>): void {
    this.notifier?.workspaceCleanupRunFinished?.(run)
    this.emitClientEvent({ type: 'workspaceCleanupRunFinished', run })
  }
}
