import { AgentTransitionDetector } from '../agent-hooks/agent-transition-detector'
import { AvatarTerminalFollowUp } from '../avatar/avatar-terminal-follow-up'
import { agentHookServer } from '../agent-hooks/server'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../shared/runtime-session-contracts'
import { parsePaneKey } from '../../shared/stable-pane-id'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { QuirkyRuntimeWithLedger } from './quirky-runtime-ledger'
import { getRuntimeDesktopSurface } from './runtime-desktop-surface'
import type { AgentStatusStoreView } from './sidebar-inputs/workspace-activity-facts-producer'
import { TerminalWorkerTurnStops } from './orchestration/terminal-worker-turn-stops'
import { TerminalWorkerApprovals } from './orchestration/terminal-worker-approvals'
import { reportWorkerTurnStop } from './orchestration/worker-turn-stop-report'
import { activeCreatorDispatch } from './orchestration/dispatch-report-mailbox'
import { currentRunCoordinatorQuirkySessionId } from './orchestration/db/runs/run-coordinator-quirky-session'
import { isEquivalentPaneKey } from './orchestration/db/pane-key-match'
import type { WorkerTerminalResourceRow } from './orchestration/worker-terminal-ownership'
import { resolveStructuredWorkerIdentity } from './structured-worker-authority'
import { chatStatusInTurn, terminalPhaseInTurn } from './orchestration/worker-auto-release-activity'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import {
  TerminalAgentPhonePush,
  type TerminalAgentWorkspaceLabels
} from './terminal-agent-phone-push'
import { QUIRKY_SIDEBAR_INPUTS_IS_MAIN } from '../../shared/sidebar-inputs-switch'
import { createKeyedTrailingEdgeCoalescer } from './keyed-trailing-edge-coalescer'

function unrefTimer(run: () => void, delayMs: number): { cancel: () => void } {
  const timer = setTimeout(run, delayMs)
  timer.unref?.()
  return { cancel: () => clearTimeout(timer) }
}

/**
 * Owns the runtime's agent transition detector, and the phone push it drives while no window
 * runs here. Both run on every host and in every build.
 */
export abstract class QuirkyRuntimeWithAgentTransitions extends QuirkyRuntimeWithLedger {
  readonly agentTransitions = new AgentTransitionDetector({
    resolveTabWorktreeId: (tabId) => this.tabs.get(tabId)?.worktreeId,
    subscribeToPtyExit: (ptyId, listener) => this.subscribeToPtyExit(ptyId, listener),
    now: Date.now
  })
  private readonly worktreeRowNotices = QUIRKY_SIDEBAR_INPUTS_IS_MAIN
    ? null
    : createKeyedTrailingEdgeCoalescer(
        () => this.emitClientEvent({ type: 'worktreeRowsChanged' }),
        { flushMs: 500, maxWaitMs: 2_000 }
      )
  private readonly terminalAgentPhonePush = new TerminalAgentPhonePush({
    // A desktop that has not shown its window yet counts as having one: that window seeds what it
    // missed rather than announcing it, so the phone hears no more than it does today.
    hasWindow: () =>
      this.authoritativeWindowId === null
        ? this.rendererGraphEpoch === 0
        : this.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID,
    readNotificationSettings: () => this.store?.getSettings().notifications,
    readWorkspaceLabels: (worktreeId, paneKey) =>
      this.readTerminalAgentWorkspaceLabels(worktreeId, paneKey),
    isWorkspaceMuted: (worktreeId) => this.isWorkspaceNotificationMuted(worktreeId),
    readHookRow: (paneKey) => this.agentTransitions.latestRow(paneKey),
    translate: (key, fallback) =>
      getRuntimeDesktopSurface().translateNotification?.(key, fallback) ?? fallback,
    dispatch: (event) => this.mobileNotifications.dispatch(event),
    setTimer: unrefTimer,
    now: Date.now
  })
  readonly terminalWorkerApprovals = new TerminalWorkerApprovals({
    getDb: () => this._orchestrationDb,
    getHandle: (paneKey) => this.getTerminalHandleForPaneKey(paneKey),
    getAuthority: (handle) => this.getOrchestrationDispatchAuthority(handle),
    isEnabled: () => this.coordinatorWorkerApprovalsEnabled(),
    hasCoordinator: (db, dispatch) => {
      const parent = activeCreatorDispatch(db, dispatch)
      const run = db.getRun(dispatch.run_id)
      const sessionId = parent
        ? parent.assignee_quirky_session_id
        : run && currentRunCoordinatorQuirkySessionId(run)
      if (sessionId && getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)) {
        return true
      }
      const handle = parent ? parent.assignee_handle : run?.coordinator_handle
      const expectedPane = parent ? parent.assignee_pane_key : run?.coordinator_pane_key
      const authority = handle ? this.getOrchestrationDispatchAuthority(handle) : null
      return !!(
        authority?.hostScope.kind === 'local' &&
        authority.launchTokenHash &&
        authority.processIncarnation &&
        authority.paneKey &&
        expectedPane &&
        isEquivalentPaneKey(expectedPane, authority.paneKey) &&
        (!parent || parent.process_incarnation === authority.processIncarnation)
      )
    },
    readScreen: (handle) => this.readTerminal(handle, { screen: true, limit: 20 }),
    onApproval: (db, dispatch, approval, handle) =>
      reportWorkerTurnStop(
        db,
        { kind: 'local', dispatch },
        {
          from: handle,
          stopKey: approval.id,
          reason: 'needs-input',
          lastOutput: approval.detail,
          approval
        },
        this.workerTurnStopReportDeps
      )
  })

  // The execution host observes its own panes, so local, SSH and paired-server workers are all seen.
  private readonly terminalWorkerTurnStops = new TerminalWorkerTurnStops({
    ...this.workerTurnStopReportDeps,
    readHookRow: (paneKey) => this.agentTransitions.latestRow(paneKey),
    setTimer: unrefTimer,
    getHandle: (paneKey) => this.getTerminalHandleForPaneKey(paneKey),
    getProcessIncarnation: (handle) => this.getTerminalProcessIncarnation(handle),
    readScreen: (handle) => this.readTerminal(handle, { screen: true, limit: 15 }),
    hasApproval: (paneKey, dispatchId) =>
      this.terminalWorkerApprovals.hasOpenForPane(paneKey, dispatchId),
    isStallBlocked: (paneKey, dispatchId) =>
      this.terminalWorkerApprovals.hasHeldForPane(paneKey, dispatchId) ||
      agentHookServer.readWorkerTerminalHookBlock(paneKey) !== null,
    readAgentStatus: (handle) =>
      this.getTerminalAgentStatus(handle).then((reading) => reading.status)
  })

  private readonly avatarTerminalFollowUp = new AvatarTerminalFollowUp({
    readHookRow: (paneKey) => this.agentTransitions.latestRow(paneKey),
    getHandle: (paneKey) => this.getTerminalHandleForPaneKey(paneKey),
    getProcessIncarnation: (handle) => this.getTerminalProcessIncarnation(handle),
    personInputAt: (handle) => {
      const ptyId = this.resolveLiveLeafForHandle(handle)?.ptyId
      return ptyId ? this.terminalRunFacts.readLastDrivingInputAt(ptyId) : null
    },
    setTimer: unrefTimer
  })

  constructor(...args: ConstructorParameters<typeof QuirkyRuntimeWithLedger>) {
    super(...args)
    this.terminalRunFacts.onInput((ptyId, at, inputKind, data) => {
      if (inputKind !== 'driving') {
        return
      }
      const handle = this.handleByPtyId.get(ptyId)
      const paneKey = handle === undefined ? null : this.getTerminalPaneKey(handle)
      if (paneKey !== null) {
        this.avatarTerminalFollowUp.notePersonInput(paneKey, data, at)
      }
    })
    this.agentTransitions.subscribe((change) => this.avatarTerminalFollowUp.observe(change))
    this.agentTransitions.subscribe((change) => this.terminalAgentPhonePush.observe(change))
    this.agentTransitions.subscribe((change) => this.terminalWorkerTurnStops.observe(change))
    this.agentTransitions.subscribe((change) => this.workerAutoReleaseActivity.observePane(change))
  }

  /** Routes a terminal's explicit finish signal through the avatar's report-only inbox. */
  receiveAvatarTerminalReport(
    handle: string,
    report: { messageId: string; result: string }
  ): boolean {
    const paneKey = this.getTerminalPaneKey(handle)
    const workspaceId = paneKey === null ? null : this.getTerminalWorktreeIdForPaneKey(paneKey)
    if (paneKey === null || workspaceId === null) {
      console.info(
        `[avatar-terminal-follow-up] dropped ${JSON.stringify({ handle, messageId: report.messageId, reason: 'terminal is unavailable' })}`
      )
      return false
    }
    return this.avatarTerminalFollowUp.receiveReport({ paneKey, handle, workspaceId, ...report })
  }

  /** Whether a worker's agent is in a turn now, working or waiting on the user; an automatic close never takes one. */
  isWorkerAgentInTurn(
    resource: Pick<WorkerTerminalResourceRow, 'pane_key' | 'terminal_handle'>
  ): boolean {
    const structured = resolveStructuredWorkerIdentity(
      resource.terminal_handle,
      this._orchestrationDb
    )
    if (structured) {
      return chatStatusInTurn(
        getStructuredAgentSessionHost()?.readStatusSummary(structured.sessionId)?.status
      )
    }
    return (
      resource.pane_key !== null &&
      terminalPhaseInTurn(this.agentTransitions.phaseOf(resource.pane_key))
    )
  }

  /** Attaches the detector; layers above subscribe their readers first. */
  attachAgentStatusStore(store: AgentStatusStoreView): () => void {
    const detachTransitions = this.agentTransitions.attach(store)
    const detachRows = this.worktreeRowNotices
      ? store.subscribeStatusRowMutations(() => this.onTitleAgentStatusChanged())
      : undefined
    const usesHookServer = store === agentHookServer
    if (usesHookServer) {
      agentHookServer.setClaudePermissionHolds(this.terminalWorkerApprovals)
    }
    return () => {
      if (usesHookServer) {
        agentHookServer.setClaudePermissionHolds(null)
      }
      detachRows?.()
      detachTransitions()
      this.avatarTerminalFollowUp.dispose()
    }
  }

  protected onTitleAgentStatusChanged(): void {
    this.worktreeRowNotices?.schedule('rows')
  }

  // The window's labels (getNotificationWorkspaceLabels), read from this host's own records.
  private readTerminalAgentWorkspaceLabels(
    worktreeId: string,
    paneKey: string
  ): TerminalAgentWorkspaceLabels {
    const store = this.store
    const tabId = parsePaneKey(paneKey)?.tabId
    const fallback =
      (tabId ? this.tabs.get(tabId)?.title?.trim() : undefined) ||
      this.agentTransitions.latestRow(paneKey)?.agentType ||
      'workspace'
    const scope = parseWorkspaceKey(worktreeId)
    if (scope?.type === 'folder') {
      const folder = store?.getFolderWorkspaces?.().find((f) => f.id === scope.folderWorkspaceId)
      const group = folder
        ? store?.getProjectGroups?.().find((item) => item.id === folder.projectGroupId)
        : undefined
      return { repoLabel: group?.name, worktreeLabel: folder?.name || fallback }
    }
    const id = scope?.type === 'worktree' ? scope.worktreeId : worktreeId
    // The listing is a cache a catalog change empties; the persisted record names it meanwhile.
    const listed = this.resolvedWorktrees.peek()?.worktrees.find((item) => item.id === id)
    const meta = listed ? undefined : store?.getWorktreeMeta(id)
    const repoId = listed?.repoId ?? (meta ? getRepoIdFromWorktreeId(id) : undefined)
    const repo = repoId ? store?.getRepo(repoId) : undefined
    return {
      repoLabel: repo?.displayName,
      worktreeLabel: listed?.displayName || listed?.branch || meta?.displayName || fallback
    }
  }
}
