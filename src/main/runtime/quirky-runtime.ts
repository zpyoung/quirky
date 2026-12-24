import type { RuntimeLinearCommandSurface } from './runtime-linear-command-surface'
import { installRuntimeLinearCommandSurface } from './runtime-linear-command-surface'
import { publishWorkspaceViewChanges } from './runtime-workspace-view-change-events'
import {
  QuirkyRuntimeWithSidebarTemporal,
  sidebarFactsRuntime
} from './sidebar-inputs/quirky-runtime-sidebar-temporal'
import type { RunPartyLiveness } from './orchestration/db/maintenance/settled-run-retirement'
import {
  structuredSessionAddressTarget,
  structuredSessionMailTarget
} from './orchestration/structured-session-mail-target'
import { resolveStructuredWorkerIdentity } from './structured-worker-authority'
import { QuirkyRuntimeWithAgentTransitions } from './quirky-runtime-agent-transitions'
import { QUIRKY_SIDEBAR_INPUTS_IS_MAIN } from '../../shared/sidebar-inputs-switch'
import type { RuntimeCommandSurfaceHost } from './quirky-runtime-core'
import type {
  AgentLaunchTabPublished,
  AgentLaunchTabPublishRequest
} from '../../shared/agent-launch-tab-publication'
import type {
  AgentLaunchPaneAddress,
  AgentLaunchPaneVerdict
} from '../../shared/agent-launch-pane-verdict'
import { askServicesFor, type AskServices } from '../fork-ask-question-tool/ask-services'
import { registerWorktreeChangeInvalidator } from '../ipc/worktree-change-invalidators'
import type { AgentSessionRecordStore } from './agent-session-record-store'
import { peekOpenedAgentSessionRecordStore } from './agent-session-record-store-slot'
import { createAgentLaunchRecordWarmupGate } from './agent-launch-record-warmup-gate'
import { WorkspaceLayoutStream, type WorkspaceLayoutReads } from './workspace-layout-stream'
import type { RemoteLayoutSnapshot } from '../../shared/remote-layout-snapshot'
import { registerDetectedWorktreeScanInvalidation } from '../ipc/worktrees/listing/register-detected-worktree-scan-invalidation'
import {
  listReferenceWorkspaces,
  selectReferenceWorkspace,
  listWorkspaceReferences
} from './runtime-reference-catalog'
import { findWorkspaceReferences } from './runtime-reference-find'
import { createReferenceAgentIndex, referenceConnectionHosts } from './runtime-reference-agents'
import type { RuntimeReferenceFindParams } from '../../shared/runtime-reference-contracts'
import { getRepoExecutionHostId } from '../../shared/execution-host'
import type { LayoutApplyReply } from '../../shared/workspace-layout/workspace-layout-command-types'
import { rekeyMovedPaneOwners } from './moved-pane-owner-rekey'
import { applyWindowLayoutCommand, type WindowLayoutCommand } from './runtime-layout-apply'
import type { TerminalCreateOptions } from './runtime-terminal-contracts'
import {
  installStructuredAgentAvailability,
  type StructuredAgentAvailabilityReader
} from './structured-agent-availability'
import { RepoIconDataUrls } from './sidebar-inputs/repo-icon-data-urls'
import { WorkspaceRowsProducer } from './sidebar-inputs/workspace-rows-producer'
import { getMainHttpClient } from '../network/http-client'
import { getRuntimeDesktopSurface } from './runtime-desktop-surface'
import { CollapseWriteOrder } from './workspace-view-collapse-writes'
import { SidebarInputsFeed } from './sidebar-inputs/sidebar-inputs-feed'
import { sidebarInputsFeedDomains } from './sidebar-inputs/sidebar-inputs-feed-domains'
import { requireSwitchedOn } from './sidebar-inputs/require-switched-on'
import { ActivityTrailStore } from './activity-trail/activity-trail-store'
import { ApprovalGate, readAgentApprovalPolicySetting } from './approvals/approval-gate'
import { PublicEventBus } from './public-events/public-event-bus'
import { installPublicEventSources } from './public-events/public-event-sources'
import { registerAgentMentionTerminalSource } from './agent-mentions/agent-mention-terminal-source'
import { AgentMentionTerminalPings } from './agent-mentions/agent-mention-terminal-pings'
import {
  AgentMentionProcessProbes,
  agentStatusOfReportedState,
  listAgentMentionTerminalPanes
} from './agent-mentions/agent-mention-terminal-panes'
import { selectRuntimeHookAgentRowForPane } from './runtime-mobile-agent-status-projection'
import type { TerminalAgent } from '../../shared/terminal-agent'
import { makePaneKey } from '../../shared/stable-pane-id'
import { installHostConsults } from '../native-chat/consult/consult-runtime-wiring'
import {
  reconcileRestartedChatWorkers,
  resumeProvenLostWorker
} from './orchestration/worker-restart-recovery'
import type {
  LegacyWorkerRecoveryCandidate,
  LegacyWorkerTerminalRecoveryResult,
  TerminalWorkspaceLaunchScope
} from './runtime-legacy-worker-terminal-recovery-types'

// Switch point: a window-fed build keeps no sidebar facts layer.
const QuirkyRuntimeSidebarBase: typeof QuirkyRuntimeWithAgentTransitions =
  QUIRKY_SIDEBAR_INPUTS_IS_MAIN
    ? QuirkyRuntimeWithSidebarTemporal
    : QuirkyRuntimeWithAgentTransitions

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- SAFETY: The existing Linear installer supplies the canonical prototype surface.
class QuirkyRuntimeService extends QuirkyRuntimeSidebarBase {
  override async ensureStructuredAgentSessionHost(): Promise<void> {
    await super.ensureStructuredAgentSessionHost()
    installHostConsults(this)
  }

  override async reconcileLegacyWorkerTerminals(
    options: { connectionId?: string; materializeRenderer?: boolean } = {}
  ): Promise<LegacyWorkerTerminalRecoveryResult> {
    const result = await super.reconcileLegacyWorkerTerminals(options)
    if (!options.connectionId && !options.materializeRenderer) {
      this.legacyWorkerRecovery.trackBackgroundWork(
        reconcileRestartedChatWorkers(this).catch((error: unknown) => {
          console.warn('[orchestration] chat worker restart reconciliation failed', error)
        })
      )
    }
    return result
  }

  protected async resumeLostOrchestrationWorker(
    candidate: LegacyWorkerRecoveryCandidate,
    scope: TerminalWorkspaceLaunchScope
  ): Promise<boolean> {
    const record = this.legacyWorkerRecoveryPersistence.takeResumeRecord(candidate)
    if (!record || this.store?.getSettings().nativeChatResumeWorkOnRestart !== true) {
      return false
    }
    const launch = this.resolveMobileSessionResumeCommand(scope, record)
    if (!launch) {
      return false
    }
    return resumeProvenLostWorker(this, candidate, () =>
      this.createTerminal(`id:${scope.id}`, { ...launch, surfaceOwner: false })
    )
  }

  /** This runtime as its sidebar facts layer; null unless built with QUIRKY_SIDEBAR_INPUTS=main. */
  get sidebarFacts() {
    return sidebarFactsRuntime(this)
  }
  // Switch point: the phone's icon source.
  readonly repoIconDataUrls = QUIRKY_SIDEBAR_INPUTS_IS_MAIN
    ? new RepoIconDataUrls({
        repos: () => this.store?.getRepos() ?? [],
        // Why not the shared desktop client: its net.fetch rejects every manual redirect.
        fetch: (url, init) => {
          const manualRedirectFetch = getRuntimeDesktopSurface().fetchRepoIcon
          return manualRedirectFetch
            ? manualRedirectFetch(url, init)
            : getMainHttpClient().fetch(url, init)
        },
        encoder: () => getRuntimeDesktopSurface().encodeRepoIconPng
      })
    : null
  // Switch point: the per-writer ordering behind ui.setCollapsed.
  readonly collapseWriteOrder = QUIRKY_SIDEBAR_INPUTS_IS_MAIN ? new CollapseWriteOrder() : null
  // Switch point: this host's workspace rows, from the listing worktree.ps reads.
  readonly workspaceRows = QUIRKY_SIDEBAR_INPUTS_IS_MAIN
    ? new WorkspaceRowsProducer({
        store: this.store,
        // Merged fresh (git scans keep their own cache): the window's metadata writes emit no
        // client event, so the shared listing may predate them.
        listVisibleWorktrees: async () =>
          this.visibleResolvedWorktreeSnapshot(await this.computeResolvedWorktrees()),
        onClientEvent: (listener, options) => this.onClientEvent(listener, options)
      })
    : null
  // Switch point: the phone's feed of the producers above; idle until this host's own phone reads.
  readonly sidebarInputsFeed = QUIRKY_SIDEBAR_INPUTS_IS_MAIN
    ? new SidebarInputsFeed(
        () =>
          sidebarInputsFeedDomains({
            facts: requireSwitchedOn(this.sidebarFacts),
            workspaceCreations: requireSwitchedOn(this.workspaceCreations),
            workspaceRows: requireSwitchedOn(this.workspaceRows),
            repoIcons: requireSwitchedOn(this.repoIconDataUrls),
            store: () => this.store,
            onClientEvent: (listener, options) => this.onClientEvent(listener, options)
          }),
        (event) => this.emitClientEvent(event)
      )
    : null

  /** What agents and scripts can wait on: chat turns, UI focus, notifications, workspace changes, activity. */
  readonly publicEvents = new PublicEventBus()
  /** The ring of public-API calls that changed something, newest 1000. */
  readonly activityTrail = new ActivityTrailStore({
    bus: this.publicEvents,
    getWindow: () => this.getAvailableAuthoritativeWindow()
  })
  /** Holds an agent's gated call for the user's answer when the approval policy says `ask`. */
  readonly approvalGate = new ApprovalGate({
    readPolicy: () => readAgentApprovalPolicySetting(this.store),
    registry: () => this.getAskServices().registry
  })

  private readonly agentMentionProcessProbes = new AgentMentionProcessProbes<TerminalAgent>(15_000)

  /** Terminal agents as @mention targets; the mention directory reads the registered source. */
  readonly unregisterAgentMentionTerminalSource = registerAgentMentionTerminalSource(
    new AgentMentionTerminalPings({
      listPanes: () =>
        listAgentMentionTerminalPanes({
          leaves: this.leaves.values(),
          handleOf: (leaf) => this.issueHandle(leaf),
          agentOf: (leaf, ptyId) => {
            const pty = this.ptysById.get(ptyId)
            const paneKey = makePaneKey(leaf.tabId, leaf.leafId)
            return this.resolvePaneAgentIdentityField(
              pty?.launchAgent,
              pty?.foregroundAgent ??
                this.agentMentionProcessProbes.confirmedAgent(ptyId, pty?.incarnationId ?? null),
              null,
              paneKey
            ).agentIdentity
          },
          reportedStateOf: (leaf, ptyId, agent) => {
            const pty = this.ptysById.get(ptyId)
            const rows = this.getAgentStatusRowsForPane(makePaneKey(leaf.tabId, leaf.leafId))
            const payload = selectRuntimeHookAgentRowForPane(rows).live?.payload
            const status =
              payload && (!payload.agentType || payload.agentType === agent)
                ? agentStatusOfReportedState(payload.state)
                : null
            // a finished hook turn alone does not show the agent still runs: it may have exited since
            const processBacked = Boolean(
              pty?.launchAgent ||
              pty?.foregroundAgent ||
              this.agentMentionProcessProbes.confirmedAgent(ptyId, pty?.incarnationId ?? null)
            )
            return processBacked || (status !== null && status !== 'idle') ? { status } : null
          },
          // a reattached pane has no launch record, and native Claude's process name is its version
          confirmAgentProcess: (leaf, ptyId) => {
            const pty = this.ptysById.get(ptyId)
            if (!pty || pty.launchAgent || pty.foregroundAgent) {
              return
            }
            this.agentMentionProcessProbes.request(ptyId, pty.incarnationId, async () =>
              (await this.isTerminalRunningSettledPromptAgent(this.issueHandle(leaf)))
                ? (this.ptysById.get(ptyId)?.foregroundAgent ?? null)
                : null
            )
          },
          nameOf: (leaf) =>
            this.getSavedPaneTitle(leaf.worktreeId, leaf.tabId, leaf.leafId) ??
            (this.tabs.get(leaf.tabId)?.title?.trim() || null)
        }),
      isSettledForDelivery: (pane) => this.isAgentSettledForDelivery(pane.ptyId),
      confirmAgentRunning: async (pane) =>
        pane.agent === 'claude' || pane.agent === 'codex'
          ? this.isTerminalRunningSettledPromptAgent(pane.terminalHandle)
          : this.isTerminalRunningAgent(pane.terminalHandle),
      typePrompt: ({ terminalHandle, text, options }) =>
        this.sendTerminalAgentPrompt(terminalHandle, text, options),
      log: (message, detail) => console.warn(message, detail)
    })
  )

  private async selectReferenceCatalogWorkspace(selector: string, cwd?: string) {
    const catalog = listReferenceWorkspaces(
      this.requireStore(),
      this.resolvedWorktrees.peek()?.worktrees
    )
    try {
      return selectReferenceWorkspace(catalog, selector, cwd)
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'selector_not_found') {
        throw error
      }
      // Why: unsaved worktrees and cold-cache branches only resolve after a worktree scan.
      const warmed = listReferenceWorkspaces(
        this.requireStore(),
        await this.listResolvedWorktrees()
      )
      return selectReferenceWorkspace(warmed, selector, cwd)
    }
  }

  async listWorkspaceReferences(selector: string, cwd?: string) {
    return listWorkspaceReferences(await this.selectReferenceCatalogWorkspace(selector, cwd))
  }

  async findWorkspaceReferences(params: RuntimeReferenceFindParams) {
    if (params.worktree && params.repo) {
      throw new Error('--repo and --worktree cannot be combined')
    }
    let workspaces = params.worktree
      ? [await this.selectReferenceCatalogWorkspace(params.worktree, params.cwd)]
      : listReferenceWorkspaces(this.requireStore(), this.resolvedWorktrees.peek()?.worktrees)
    if (params.repo) {
      const repo = await this.resolveRepoSelector(params.repo)
      workspaces = workspaces.filter(
        (row) =>
          row.kind === 'worktree' &&
          row.repoId === repo.id &&
          row.hostId === getRepoExecutionHostId(repo)
      )
    }
    return findWorkspaceReferences(params, {
      workspaces,
      agents: async (workspaceKeys) =>
        createReferenceAgentIndex(
          this,
          this.getOrchestrationDbIfAvailable(),
          await this.openAgentSessionRecordStore(),
          workspaceKeys,
          referenceConnectionHosts(this.listRepos())
        )
    })
  }

  constructor(...args: ConstructorParameters<typeof QuirkyRuntimeWithAgentTransitions>) {
    super(...args)
    // Why: the runtime listing re-runs a scan the worktree-change generation overtook and re-lists
    // through this runtime's scan cache, so a worktree change must reach both. The desktop IPC
    // module registers the generation bump at load; a headless host never loads it.
    registerDetectedWorktreeScanInvalidation()
    registerWorktreeChangeInvalidator((repoId) => this.invalidateWorktreeCatalog(repoId))
    publishWorkspaceViewChanges(this.store, (event) => this.emitClientEvent(event))
    installPublicEventSources({
      bus: this.publicEvents,
      runtime: this,
      store: this.store,
      getWindow: () => this.getAvailableAuthoritativeWindow()
    })
  }

  override onPtyExit(
    ...args: Parameters<QuirkyRuntimeWithAgentTransitions['onPtyExit']>
  ): ReturnType<QuirkyRuntimeWithAgentTransitions['onPtyExit']> {
    const [ptyId, , exitIncarnationId] = args
    // Read first: the exit prunes the record and the handle.
    const pty = this.ptysById.get(ptyId)
    const terminalHandle = this.handleByPtyId.get(ptyId)
    const result = super.onPtyExit(...args)
    const staleExit =
      exitIncarnationId && pty?.incarnationId && exitIncarnationId !== pty.incarnationId
    if (pty && !staleExit) {
      this.publicEvents.publish({
        topic: 'workspace',
        type: 'terminal.exited',
        data: {
          worktreeId: pty.worktreeId,
          ...(terminalHandle === undefined ? {} : { terminalHandle })
        }
      })
    }
    return result
  }

  getAskServices(): AskServices {
    return askServicesFor(this, () => Boolean(this.getAvailableAuthoritativeWindow()))
  }

  protected override onPaneProcessEnded(paneKey: string, exitedHandle: string): void {
    // a late exit from a replaced terminal must not resolve the new process's ask
    const currentHandle = this.getTerminalHandleForPaneKey(paneKey)
    if (currentHandle && currentHandle !== exitedHandle) {
      return
    }
    try {
      this.getAskServices().resolvePaneClosed(paneKey)
    } catch (error) {
      console.error('[ask] resolving the closed pane asks failed:', error)
    }
  }

  private structuredAgentAvailability?: ReturnType<typeof installStructuredAgentAvailability>

  /** This host's agent health snapshot and every replacement, from first use; returns the release. */
  subscribeStructuredAgentAvailability(read: StructuredAgentAvailabilityReader): () => void {
    this.structuredAgentAvailability ??= installStructuredAgentAvailability(this.store, this)
    return this.structuredAgentAvailability.subscribe(read)
  }

  /** Whether a window owns the layout and can show a launch's tab ahead of its process. */
  canPublishAgentLaunchTab(): boolean {
    return Boolean(this.notifier?.publishAgentLaunchTab && this.getAvailableAuthoritativeWindow())
  }

  /** Shows an agent launch's tab before its process exists, in the window that owns the layout;
   *  null when no window does, and the launch's tab then appears when it spawns, as before. */
  publishAgentLaunchTab(
    request: Omit<AgentLaunchTabPublishRequest, 'requestId'>
  ): Promise<AgentLaunchTabPublished> | null {
    if (!this.notifier?.publishAgentLaunchTab || !this.getAvailableAuthoritativeWindow()) {
      return null
    }
    return this.notifier.publishAgentLaunchTab(request)
  }

  /** Tells the window a launch pane's fate: it keeps a final one on the tab, clears a settled one,
   *  and takes a withdrawn pane back (the pane alone when the user split the tab). */
  reportAgentLaunchPaneVerdict(
    pane: AgentLaunchPaneAddress,
    verdict: AgentLaunchPaneVerdict
  ): void {
    this.notifier?.agentLaunchPaneVerdict?.({ ...pane, verdict })
  }

  private readonly agentLaunchRecordWarmup = createAgentLaunchRecordWarmupGate({
    isOpen: () => peekOpenedAgentSessionRecordStore() !== null,
    open: () => this.openAgentSessionRecordStore()
  })

  /** Startup is done; the launch record may open once a client that can launch is here too. */
  noteAgentLaunchStartupSettled(): void {
    this.agentLaunchRecordWarmup.startupSettled()
  }

  /** A client that can call `agent.launch` connected; its first launch should not open the record. */
  noteAgentLaunchClientReady(): void {
    this.agentLaunchRecordWarmup.launchClientReady()
  }

  /** Plans an agent launch a window pane's own spawn asks for, with the planner every host launch
   *  uses, including its runtime fact. */
  async planAgentPaneLaunch(
    worktreeId: string,
    opts: TerminalCreateOptions
  ): Promise<TerminalCreateOptions> {
    const workspace = await this.resolveTerminalWorkspaceLaunchScope(`id:${worktreeId}`)
    return this.resolveAgentTerminalCreateOptions(workspace, opts)
  }

  /** Whether a running process holds this pane now: such a pane is attached to, never launched into. */
  hasLiveTerminalForPaneKey(paneKey: string): boolean {
    return this.getPtyRecordForPaneKey(paneKey)?.connected === true
  }

  /** The pane behind `handle` when agent sleep stopped its agent and no process runs there now. */
  sleepingAgentForTerminalHandle(handle: string): { worktreeId: string; paneKey: string } | null {
    const paneKey = this.getPaneKeyForTerminalHandle(handle)
    const worktreeId = this.getTerminalWorktreeIdForHandle(handle)
    if (paneKey === null || worktreeId === null || this.hasLiveTerminalForPaneKey(paneKey)) {
      return null
    }
    const record =
      this.getWorkspaceSessionForWorktree(worktreeId)?.sleepingAgentSessionsByPaneKey?.[paneKey]
    // a tab-open-only record resumes only when its tab opens, so a background wake can't reach it
    return record?.worktreeId === worktreeId && record.restoreOnTabOpenOnly !== true
      ? { worktreeId, paneKey }
      : null
  }

  /** The handle of the process running in `handle`'s pane now, which a wake or restart reissues. */
  liveTerminalHandleInPaneOf(handle: string): string | null {
    const paneKey = this.getPaneKeyForTerminalHandle(handle)
    return paneKey === null ? null : this.liveTerminalHandleForPaneKey(paneKey)
  }

  /** The handle of the process running in the pane now; null while nothing runs there. */
  liveTerminalHandleForPaneKey(paneKey: string): string | null {
    return this.hasLiveTerminalForPaneKey(paneKey)
      ? this.getTerminalHandleForPaneKey(paneKey)
      : null
  }

  /** Asks the window to wake the worktree's sleeping agents in the background; false without one. */
  wakeSleepingAgents(worktreeId: string): boolean {
    if (!this.notifier?.resumeSleepingAgents || !this.getAvailableAuthoritativeWindow()) {
      return false
    }
    this.notifier.resumeSleepingAgents(worktreeId)
    return true
  }

  protected orchestrationRunPartyLiveness(): RunPartyLiveness {
    return {
      isLiveHandle: (handle) => this.isLiveOrchestrationHandle(handle),
      isLivePane: (paneKey) => this.hasLiveTerminalForPaneKey(paneKey),
      waitedMailboxes: () => this.messageWaiters.map.keys()
    }
  }

  /** Whether anyone can still read this mailbox: a waiter, an open terminal or a reachable chat. */
  private isLiveOrchestrationHandle(handle: string): boolean {
    if ((this.messageWaiters.get(handle)?.size ?? 0) > 0 || this.handles.has(handle)) {
      return true
    }
    const db = this._orchestrationDb
    const identity = resolveStructuredWorkerIdentity(handle, db)
    const sessionTarget = identity
      ? structuredSessionMailTarget(identity.sessionId, db)
      : structuredSessionAddressTarget(handle, db)
    return sessionTarget != null
  }

  private readonly workspaceLayoutStream = new WorkspaceLayoutStream({
    store: () => this.store,
    homeHostId: (key) => this.tryGetWorkspaceSessionHostIdForWorktree(key),
    // An empty title is no title.
    liveTitle: (ptyId) => this.getTrackedDisplayTitleForPty(ptyId) || null,
    paneStartFact: (paneKey, binding) => this.paneStartStatuses?.get(paneKey, binding) ?? null
  })

  protected markPaneLiveTitlesDirty(): void {
    this.workspaceLayoutStream.markLiveTitlesDirty()
  }

  /** The read-only layout stream (`layout.subscribe`, not advertised yet). */
  subscribeWorkspaceLayouts(
    listener: Parameters<WorkspaceLayoutStream['subscribe']>[0]
  ): ReturnType<WorkspaceLayoutStream['subscribe']> {
    return this.workspaceLayoutStream.subscribe(listener)
  }

  /** Main's one layout projection for readers beside the stream, with or without a window. */
  get workspaceLayoutReads(): WorkspaceLayoutReads {
    return this.workspaceLayoutStream
  }

  /** A window's layout command (`layout.apply`), applied to the partitions that hold its tab. */
  async applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply> {
    // A workspace's first surface comes after the live terminals main is placing.
    const placing = this.livePlacementSettledFor(command)
    const apply = (): Promise<LayoutApplyReply> =>
      applyWindowLayoutCommand(
        this.requireStore(),
        (worktreeId, tabId) =>
          tabId !== null
            ? this.getWorkspaceSessionHostIdsForTab(worktreeId, tabId)
            : [this.tryGetWorkspaceSessionHostIdForWorktree(worktreeId) ?? []].flat(),
        command,
        (move) => rekeyMovedPaneOwners(this, move)
      )
    // A window's sleep or wake lands after the hook statuses main accepted before it, as in the window.
    const reply = await (command.type === 'sleep' || command.type === 'wake'
      ? this.inResumeRecordOrder(apply)
      : (placing?.then(apply) ?? apply()))
    // Sent before the reply, so the window can wait for the frame that shows the change.
    return { ...reply, frameSeq: this.workspaceLayoutStream.settledSeq() }
  }

  /** This desktop's display-only copy of each paired server's layout (`layout.getRemoteSnapshots`). */
  getRemoteLayoutSnapshots(): Record<string, RemoteLayoutSnapshot> {
    return this.store?.getRemoteLayoutSnapshots?.() ?? {}
  }

  /** The launch record when it is already open, for a reader that must not wait for it. */
  openedAgentSessionRecordStore(): AgentSessionRecordStore | null {
    return peekOpenedAgentSessionRecordStore()
  }
}
// Linear installs these methods on the final runtime prototype below.
// oxlint-disable-next-line typescript/consistent-type-definitions -- SAFETY: This merge models the installed Linear API.
interface QuirkyRuntimeService extends RuntimeLinearCommandSurface {}

type QuirkyRuntimeServiceExport = RuntimeCommandSurfaceHost<QuirkyRuntimeService>
const QuirkyRuntimeServiceExport: {
  new (...args: ConstructorParameters<typeof QuirkyRuntimeService>): QuirkyRuntimeServiceExport
  readonly prototype: QuirkyRuntimeServiceExport
} = QuirkyRuntimeService
export { QuirkyRuntimeServiceExport as QuirkyRuntimeService }
installRuntimeLinearCommandSurface(QuirkyRuntimeServiceExport.prototype)

export type { LegacyWorkerTerminalRecoveryResult } from './runtime-legacy-worker-terminal-recovery-types'
export type {
  RuntimeAutomationCreateInput,
  RuntimeAutomationUpdateInput
} from './runtime-automation-controller'
export type { SubscriptionRegistration } from './runtime-subscription-registry'
export type {
  OrchestrationCompatibilityCallerAuthority,
  OrchestrationCompatibilityTerminalAuthority,
  RuntimeTerminalAgentStatusEvent
} from './runtime-terminal-contracts'
export type { MessageWaitResult } from './runtime-message-waiters'
export type { AccountsSnapshot, CodexRateLimitResetRpcResult } from './runtime-account-controller'
export type {
  MobileNotificationDispatchEvent,
  MobileNotificationDismissEvent,
  MobileNotificationEvent
} from './runtime-mobile-notification-controller'
export type { RuntimeTerminalDataMeta } from './runtime-terminal-stream-consumers'
export type { RemoteFetchResult, RemoteTrackingBase } from './runtime-remote-fetch-controller'
export {
  computeTerminalTailWaitState,
  tailGainedNewerBlockedReason,
  type TerminalTailWaitState
} from './terminal-wait-tail-state'
export { appendNormalizedToTailBuffer } from './terminal-tail-buffer'
export { appendNormalizedToMultilineTailBufferUnwindowed } from './terminal-tail-redraw-buffer'
export { buildPreview } from './terminal-tail-state'
export { buildRestoredTerminalTailSeed } from './terminal-tail-restore-seed'
export { projectTerminalTailLines } from '../daemon/terminal-screen-projection'
export { resolveWorktreeScanCacheTtlMs } from './runtime-worktree-scan-cache'
export type {
  RuntimeWorktreeLifecycleEvent,
  DriverState,
  PtyLayoutTarget,
  PtyLayoutState,
  ApplyLayoutResult,
  RuntimeRendererReloadFence
} from './quirky-runtime-core'
export {
  AUTHORITATIVE_TERMINAL_SNAPSHOT_TIMEOUT_MS,
  WORKTREE_SCAN_ADMIN_RECONCILE_INTERVAL_MS,
  WORKTREE_SCAN_ADMIN_FINGERPRINT_TIMEOUT_MS
} from './quirky-runtime-postlude'
