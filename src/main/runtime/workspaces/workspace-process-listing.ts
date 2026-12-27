import { loopChatPayer } from '../../fork-loops/loop-chat-payer'
import {
  pluginApprovalAttentionFor,
  pluginApprovalBrokerFor
} from '../../needs-you/plugin-approval-brokers'
import { wakeDurableVerification } from '../../pi-durable/durable-verification-wakes'
import { resolveStructuredCodexAccountKind } from '../structured-agent-account-home'
import { ensurePortBlockForWorkspaceId } from '../../ports/workspace-port-block-assignment'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/structured-agent-session-registry'
import { collectRuntimeWorktreeAgentSources } from '../runtime-worktree-agent-sources'
import { QuirkyRuntimeWithWorktreePsDependencies } from './workspace-process-listing-dependencies'
import { DEFAULT_WORKTREE_PS_LIMIT } from '../quirky-runtime-postlude'
import type { RuntimeWorktreePsResult } from '../../../shared/runtime-types'
import type { ResolvedWorktreeSnapshot } from '../runtime-resolved-worktree-cache'
import { buildRuntimeWorktreePsSummaries } from '../runtime-worktree-ps-summaries'
import {
  buildRuntimeWorktreeSummaryPathIndex,
  createRuntimeWorktreePsSummaryLookup
} from '../runtime-worktree-summary-paths'
import {
  applyRuntimeWorktreePsSessionActivity,
  applyRuntimeWorktreePsTerminalActivity
} from '../runtime-worktree-ps-activity'
import { applyRuntimeWorktreePsUnverifiableTerminals } from '../runtime-worktree-ps-unverifiable-terminals'
import { attachRuntimeWorktreeAgentRows } from '../runtime-worktree-agent-rows'
import { attachRuntimeWorktreeAgentRowWaits } from '../runtime-worktree-agent-row-waits'
import { requireLoopService } from '../rpc/methods/fork-loops/service-binding'
import { attachWorktreeLoopSummaries } from '../../fork-loops/worktree-ps-loop-summary'
import { compareWorktreePs } from '../runtime-worktree-status-projection'
import type { Repo } from '../../../shared/repo-types'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import type { GlobalSettings } from '../../../shared/global-settings-types'
import { structuredAgentProxyOverlay } from '../structured-agent-shell-environment'
import { enrichMissingRepoGitRemoteIdentities } from '../../repo-git-remote-identity-enrichment'
import { enrichRepoGitUsernames } from '../../repo-git-username-enrichment'
import {
  ensureStructuredAgentSessionHost as installStructuredAgentSessionHost,
  onNativeChatUnsharedSkillPathsChange,
  onPiProgressModeChanged
} from '../structured-agent-session-runtime'
import {
  createStructuredAttentionMobileDelivery,
  readStructuredAttentionWorkspaceLabels
} from '../structured-agent-session-mobile-attention'
import {
  createStructuredAgentSessionLogger,
  neverThrowingStructuredAgentSessionLogger
} from '../../native-chat/agent-session-wire/structured-agent-session-logger'
import { openAgentSessionRecordStoreOnce } from '../agent-session-record-store-slot'
import type { AgentSessionRecordStore } from '../agent-session-record-store'
import { maybeAutoRenameWorkspaceOnFirstStructuredTurn } from '../../agent-hooks/first-work-structured-session-rename'
import { firstWorkRenameDeps } from '../../agent-hooks/first-work-rename-runtime'
import {
  canRetryFirstWorkBranchName,
  retryFirstWorkBranchName
} from '../../agent-hooks/first-work-branch-rename'
import type {
  FirstWorkBranchNameAction,
  FirstWorkBranchNameResult
} from '../../../shared/branch-name-from-work'
import { normalizeHostedReviewHeadRef } from '../../../shared/hosted-review-refs'
import { getExplicitWorktreeIdSelector } from '../runtime-worktree-selection'
import { createStructuredChatNamingHandler } from '../../native-chat/structured-chat-naming'
import { structuredChatNamingDeps } from '../structured-chat-naming-runtime'
import { getProfileUserDataPath } from '../../quirky-profiles/profile-storage-paths'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import { buildWorktreeListingPage } from '../worktree-listing-host-scope'
import {
  structuredWorkerOpenTaskTitle,
  structuredWorkerOwesWork
} from '../structured-worker-custody'
import { resolveTuiAgentLaunchEnv } from '../../../shared/tui-agent-launch-defaults'
import { preModeChatGetsFullAccess } from '../../../shared/agent-chat-permission-mode'
import { isTuiAgent } from '../../../shared/tui-agent-config'
import { nativeChatShellEnvironmentPolicy } from '../../../shared/native-chat-shell-environment'
import { resolveDirenvEnvironment } from '../direnv-directory-environment'
import { claudeStructuredAuthPolicyForSettings } from '../../claude-accounts/claude-structured-auth-policy'
import { resolveStructuredAgentCommand } from '../../native-chat/structured-agent-command-resolution'
import { structuredAgentConfiguredArgs } from '../../native-chat/structured-agent-configured-args'
import { claudeCliFlagSupport } from '../../claude/claude-cli-flag-support'
import { defaultSharedSkillSessionRegistry } from '../../native-chat/shared-skills/shared-skill-session-registry'
import {
  runtimeHiddenHostIds,
  runtimeHiddenRepos,
  runtimeVisibleRepos,
  withoutHiddenHosts
} from '../runtime-visible-catalog'
import { isWorkspaceNotificationMuted } from '../workspace-notification-mute'
import { editorWorkspaceRootIn } from '../../native-chat/turn-review/unsaved-text/editor-workspace-root'
import { getTraceObservation } from '../../trace-observation/runtime-trace-observation'
import { createUnsavedTextGateway } from '../../native-chat/turn-review/unsaved-text/unsaved-text-gateway'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import { workspaceKnowledgeProject } from './workspace-knowledge-project'
import {
  chatWorkerDispatches,
  chatWorkerTurnStopReporter
} from '../orchestration/chat-worker-turn-stops'
import { WorkerStallWatch } from '../orchestration/worker-stall'
import { WorkerAutoReleaseActivity } from '../orchestration/worker-auto-release-activity'
import { createStructuredChatAccountSelection } from '../structured-chat-account-selection'

export abstract class QuirkyRuntimeWithGetWorktreePs extends QuirkyRuntimeWithWorktreePsDependencies {
  protected readonly workerAutoReleaseActivity = new WorkerAutoReleaseActivity(
    () => this._orchestrationDb
  )
  private readonly chatWorkerStalls = new WorkerStallWatch(this.workerTurnStopReportDeps)

  async firstWorkBranchName(
    worktreeSelector: string,
    branch: string,
    action: FirstWorkBranchNameAction
  ): Promise<FirstWorkBranchNameResult> {
    const expectedBranch = normalizeHostedReviewHeadRef(branch)
    const worktreeId = getExplicitWorktreeIdSelector(worktreeSelector)
    const store = this.requireStore()
    if (
      !worktreeId ||
      !canRetryFirstWorkBranchName(worktreeId, expectedBranch) ||
      !store.getSettings().autoRenameBranchFromWork
    ) {
      return { available: false, renamed: false }
    }
    const worktree = await this.showManagedWorktree(worktreeSelector)
    const available =
      worktree.hostId === LOCAL_EXECUTION_HOST_ID &&
      !worktree.isArchived &&
      normalizeHostedReviewHeadRef(worktree.branch) === expectedBranch
    const renamed =
      available && action !== 'available'
        ? await retryFirstWorkBranchName(
            worktree.id,
            expectedBranch,
            action,
            firstWorkRenameDeps(store, this)
          )
        : false
    return {
      available,
      renamed,
      ...(available && worktree.firstAgentMessageRenameError ? { retry: true } : {})
    }
  }

  protected observeChatWorkerStall(sessionId: string, working: boolean): void {
    const db = this._orchestrationDb
    this.chatWorkerStalls.observe(
      sessionId,
      working && db && chatWorkerDispatches(sessionId, db).length
        ? () => {
            const host = getStructuredAgentSessionHost()
            const status = host?.readStatusSummary(sessionId)
            if (
              this._orchestrationDb !== db ||
              status?.status !== 'working' ||
              !status.hostExecutionOwned ||
              status.stopping
            ) {
              return undefined
            }
            const worker = chatWorkerDispatches(sessionId, db)[0]
            if (!worker) {
              return undefined
            }
            const turn = host?.readTurnProgress(sessionId)
            return turn
              ? {
                  db,
                  target: { kind: 'local', dispatch: worker.dispatch },
                  handle: worker.from,
                  sessionId,
                  turnKey: turn.turnId,
                  progress: turn.providerActivityAt
                }
              : null
          }
        : null
    )
  }
  async getWorktreePs(
    limit = DEFAULT_WORKTREE_PS_LIMIT,
    sourceDefaultsSupported = true,
    includeAgentWait = false,
    removalWorktreeIds: readonly string[] = []
  ): Promise<RuntimeWorktreePsResult> {
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error('invalid_limit')
    }
    const snapshot = await this.listResolvedWorktreeSnapshot()
    const visible = this.visibleResolvedWorktreeSnapshot(snapshot, sourceDefaultsSupported)
    const visibleWorktrees = new Set(visible.worktrees)
    const removalIds = new Set(removalWorktreeIds)
    const resolvedWorktrees = snapshot.worktrees.filter(
      (worktree) =>
        visibleWorktrees.has(worktree) ||
        (worktree.hostId === LOCAL_EXECUTION_HOST_ID && removalIds.has(worktree.id))
    )
    const { platformByRepoId } = snapshot
    const freshPtyLiveness = await this.refreshPtyWorktreeRecordsFromController(resolvedWorktrees)
    const repoById = new Map((this.store?.getRepos() ?? []).map((repo) => [repo.id, repo]))
    const summaries = buildRuntimeWorktreePsSummaries({
      store: this.store,
      resolvedWorktrees,
      platformByRepoId
    })

    const getSummary = createRuntimeWorktreePsSummaryLookup(
      summaries,
      buildRuntimeWorktreeSummaryPathIndex(summaries, resolvedWorktrees, platformByRepoId)
    )
    const session = this.store?.getWorkspaceSession?.()
    const countedPtyIds = new Set<string>()
    const terminalTitleEvidenceByWorktreeId = applyRuntimeWorktreePsTerminalActivity({
      freshPtyLiveness,
      countedPtyIds,
      leaves: this.leaves.values(),
      ptysById: this.ptysById,
      tabs: this.tabs,
      session,
      getPaneKey: (leaf) => this.makeRuntimePaneKey(leaf),
      getTitleDisplayClear: (ptyId) => this.getPtyTitleDisplayClear(ptyId),
      getSummary
    })
    applyRuntimeWorktreePsUnverifiableTerminals({
      countedPtyIds,
      leaves: this.leaves.values(),
      ptysById: this.ptysById,
      getLivenessVerdict: (ptyId) => this.getPtyLivenessVerdict(ptyId),
      getSummary
    })
    const { mirroredWorktreeIdByTabId, connectedPtyEvidence } =
      applyRuntimeWorktreePsSessionActivity({
        store: this.store,
        summaries,
        repoById,
        ptysById: this.ptysById,
        tabs: this.tabs,
        getTerminalHandlesForPty: (ptyId) => this.getExistingTerminalHandlesForPtyId(ptyId),
        getSummary
      })
    const rowSources = collectRuntimeWorktreeAgentSources({
      mirroredWorktreeIdByTabId,
      connectedPtyEvidence,
      // Structured sessions are in here too: the host publishes them into the same store.
      hookSnapshots: this.getAgentStatusSnapshotFn?.() ?? [],
      readStructuredSummary: getStructuredAgentSessionHost()?.readStatusSummary
    })
    attachRuntimeWorktreeAgentRows({
      summaries,
      terminalTitleEvidenceByWorktreeId,
      rowSources,
      orchestrationByPaneKey: this.agentOrchestrationProjection.buildByPaneKey(),
      getSummary
    })
    attachWorktreeLoopSummaries(summaries, () => requireLoopService(this))

    const sorted = [...summaries.values()].sort(compareWorktreePs)
    // Why: the same cap starvation as worktree.list — a host whose rows all sort last gets no
    // page at all, which is indistinguishable from it having no workspaces (#18104).
    const page = buildWorktreeListingPage(
      sorted,
      limit,
      withoutHiddenHosts(this.listKnownExecutionHostIds(), runtimeHiddenHostIds(this.store))
    )
    return includeAgentWait
      ? attachRuntimeWorktreeAgentRowWaits(page, rowSources, connectedPtyEvidence.paneKeys, this)
      : page
  }

  /** A resolved listing as clients see it: no hidden repo, and imported worktrees only where the
   *  desktop shows them, through the same visibility gate as worktree.list. */
  protected visibleResolvedWorktreeSnapshot(
    snapshot: ResolvedWorktreeSnapshot,
    sourceDefaultsSupported = true
  ): ResolvedWorktreeSnapshot {
    const visibilitySettings = this.store?.getSettings()
    const visibilitySourceMatchersByRepoId = this.buildRuntimeVisibilitySourceMatchersByRepoId(
      snapshot.worktrees,
      sourceDefaultsSupported,
      visibilitySettings
    )
    const hiddenRepos = runtimeHiddenRepos(this.store)
    return {
      ...snapshot,
      worktrees: snapshot.worktrees.filter(
        (worktree) =>
          !hiddenRepos.hasWorktree(worktree) &&
          this.isRuntimeWorktreeVisible(
            worktree,
            visibilitySourceMatchersByRepoId.get(worktree.repoId),
            sourceDefaultsSupported,
            visibilitySettings
          )
      )
    }
  }

  /** The agent's configured env, with the account a desktop that owns this host's accounts chose
   *  laid over it, as its own launches here carry. */
  protected structuredAgentLaunchEnv(
    agent: StructuredAgentId,
    settings: Pick<GlobalSettings, 'agentDefaultEnv' | 'httpProxyUrl' | 'httpProxyBypassRules'>
  ) {
    return structuredAgentProxyOverlay(settings, {
      ...resolveTuiAgentLaunchEnv(agent, settings.agentDefaultEnv),
      ...this.accounts.hostLaunchEnvFor(agent)
    })
  }

  /** Whether a terminal agent pane in the workspace is mid-turn, so a restore of its files waits. */
  async hasWorkingTerminalAgent(
    workspaceId: string,
    exceptPanes?: ReadonlySet<string>
  ): Promise<boolean> {
    const { terminals } = await this.listTerminals(`id:${workspaceId}`)
    const statuses = await Promise.all(
      terminals
        .filter((terminal) => terminal.connected && terminal.ptyId)
        .filter(({ tabId, leafId }) => !exceptPanes?.has(`${tabId}:${leafId}`))
        .map((terminal) => this.getTerminalAgentStatus(terminal.handle).catch(() => null))
    )
    return statuses.some(
      (status) =>
        status?.isRunningAgent === true &&
        (status.status === 'working' || status.status === 'permission')
    )
  }

  /** The folder behind the id a window's editor tabs carry, or null when unknown. */
  protected editorWorkspaceRoot(workspaceId: string): string | null {
    return editorWorkspaceRootIn(this.store, workspaceId)
  }

  listRepos(): Repo[] {
    return this.store?.getRepos() ?? []
  }

  /** What a client may list: the desktop's visible rows, never a retained source. */
  listVisibleRepos(): Repo[] {
    return runtimeVisibleRepos(this.store)
  }

  enrichMissingRepoGitRemoteIdentities(): void {
    if (!this.store) {
      return
    }
    enrichMissingRepoGitRemoteIdentities(this.store, {
      onChanged: () => {
        this.invalidateResolvedWorktreeCache()
        this.notifyReposChanged()
      }
    })
  }

  enrichRepoGitUsernames(): void {
    const store = this.store
    if (!store?.setResolvedRepoGitUsername) {
      return
    }
    enrichRepoGitUsernames(
      {
        getRepos: () => store.getRepos(),
        setResolvedRepoGitUsername: store.setResolvedRepoGitUsername.bind(store)
      },
      { onChanged: () => this.notifyReposChanged() }
    )
  }

  /** The host pushes no phone notification for this workspace; see the module. */
  isWorkspaceNotificationMuted(workspaceId: string): boolean {
    const store = this.store
    return (
      !!store &&
      isWorkspaceNotificationMuted(
        { store, resolvedWorktrees: this.resolvedWorktrees.peek()?.worktrees ?? null },
        workspaceId
      )
    )
  }

  /** The durable record store alone, without the chat host: launch admission needs only its
   *  ledger. A host installed later is built on this same store. */
  async openAgentSessionRecordStore(): Promise<AgentSessionRecordStore> {
    const { store } = await openAgentSessionRecordStoreOnce({
      stateDirectory: getProfileUserDataPath(),
      hostId: LOCAL_EXECUTION_HOST_ID,
      logger: neverThrowingStructuredAgentSessionLogger(createStructuredAgentSessionLogger())
    })
    return store
  }

  /**
   * Installs the structured agent-session host on first use. Lazy for the same
   * reason the orchestration DB is: the profile's user-data path is not final
   * until the app is ready, and a runtime nobody drives a chat session on never
   * builds the chat host. The record store it sits on may already be open, from
   * a launch's admission.
   */
  async ensureStructuredAgentSessionHost(): Promise<void> {
    const logger = createStructuredAgentSessionLogger()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this layer only runs as part of QuirkyRuntimeService, and windows and Observe are keyed by that object.
    const runtime = this as unknown as QuirkyRuntimeService
    const nameChat = createStructuredChatNamingHandler(
      structuredChatNamingDeps(
        () => this.requireStore(),
        {
          resolveWorkspace: async (workspaceId) => {
            const target = await this.resolveRuntimeFileTarget(`id:${workspaceId}`)
            return { path: target.worktree.path, executionHostId: target.executionHostId }
          },
          getAgentEnvResolvers: () => this.getCommitMessageAgentEnvironmentResolvers(),
          workerTaskTitle: (record) =>
            structuredWorkerOpenTaskTitle(this.getOrchestrationDbIfAvailable?.() ?? null, record),
          retitleOpenTab: (workspaceId, sessionId) =>
            this.refreshStructuredConversationTabTitle(workspaceId, sessionId)
        },
        logger
      )
    )
    await installStructuredAgentSessionHost({
      stateDirectory: getProfileUserDataPath(),
      hostId: LOCAL_EXECUTION_HOST_ID,
      claimKeyId: this.agentSessionClaimSigner.keyId,
      // The host's local trace file (the desktop's or quirkyd's own), plus the console.
      logger,
      // Resolves folder workspaces as well as git worktrees, so a chat session
      // in a plain folder lands in the folder rather than failing to resolve.
      resolveWorkspacePath: async (workspaceId) =>
        (await this.resolveRuntimeFileTarget(`id:${workspaceId}`)).worktree.path,
      resolveWorkspaceProject: (workspaceId) =>
        workspaceKnowledgeProject(this.requireStore(), workspaceId),
      hasWorkingTerminalAgent: (workspaceId) => this.hasWorkingTerminalAgent(workspaceId),
      traceObservation: () => getTraceObservation(runtime),
      chatPayer: loopChatPayer(runtime),
      unsavedText: createUnsavedTextGateway({
        runtime,
        workspaceRoot: (workspaceId) => this.editorWorkspaceRoot(workspaceId)
      }),
      resolveWorkspacePortBlock: (workspaceId) =>
        ensurePortBlockForWorkspaceId(this.requireStore(), workspaceId, (change) =>
          this.notifyWorkspacePortBlockMirrored(change)
        ),
      resolveClaudeCommand: (options) =>
        resolveStructuredAgentCommand('claude', this.requireStore().getSettings(), options),
      resolveCodexCommand: (options) =>
        resolveStructuredAgentCommand('codex', this.requireStore().getSettings(), options),
      resolveLaunchArgs: (agent) =>
        structuredAgentConfiguredArgs(agent, this.requireStore().getSettings()),
      // Wired only here, so a test runtime never runs a real `claude --version`.
      claudeCliFlags: claudeCliFlagSupport,
      goesOnWithSavedWork: true,
      ownerApprovals: {
        broker: () => pluginApprovalBrokerFor(runtime),
        attention: () => pluginApprovalAttentionFor(runtime)
      },
      onChecklistPublished: (sessionId) => wakeDurableVerification(sessionId),
      nativeChatVisuals: {
        isEnabled: () => this.requireStore().getSettings().nativeChatInlineVisuals !== false
      },
      piProgressMode: () => {
        const settings = this.requireStore().getSettings()
        return settings.piBoltProgressRecovery === true
          ? 'recover'
          : settings.piBoltProgressAdvice === true
            ? 'advise'
            : settings.piBoltProgressObservation === true
              ? 'observe'
              : 'off'
      },
      onPiProgressModeChanged: (listener) => onPiProgressModeChanged(this.requireStore(), listener),
      takesViewAnswers: () => this.requireStore().getSettings().nativeChatViewReplies !== false,
      nativeChatSharedSkills: {
        unsharedSkillPaths: () => this.requireStore().getSettings().nativeChatUnsharedSkills ?? [],
        onUnsharedSkillPathsChange: (listener) =>
          onNativeChatUnsharedSkillPathsChange(this.requireStore(), listener),
        registry: defaultSharedSkillSessionRegistry
      },
      resolveShellEnvironmentPolicy: () =>
        nativeChatShellEnvironmentPolicy(this.requireStore().getSettings()),
      resolveDirectoryEnvironment: (directory, env) =>
        resolveDirenvEnvironment({ directory, env, logger }),
      resolveClaudeAuthPolicy: () =>
        claudeStructuredAuthPolicyForSettings(this.requireStore().getSettings()),
      resolveAgentFullAccess: (agent) =>
        isTuiAgent(agent) && preModeChatGetsFullAccess(agent, this.requireStore().getSettings()),
      resolveAgentLaunchEnv: (agent) => {
        const settings = this.requireStore().getSettings()
        return isTuiAgent(agent)
          ? this.structuredAgentLaunchEnv(agent, settings)
          : structuredAgentProxyOverlay(settings, {})
      },
      resolveAgentCommandSettings: () => this.requireStore().getSettings(),
      resolveCodexAccountKind: (home) =>
        resolveStructuredCodexAccountKind(home, this.requireStore().getSettings()),
      resolveAgentAccountHome: (agent) => this.resolveStructuredAgentAccountHome(agent),
      chatAccounts: createStructuredChatAccountSelection({
        dataDirectory: getProfileUserDataPath(),
        settings: () => this.requireStore().getSettings(),
        codex: () => this.accounts.chatCodexRuntimeHome(),
        launchEnv: (provider) =>
          this.structuredAgentLaunchEnv(provider, this.requireStore().getSettings())
      }),
      ...(this.prepareCodexCatalogProbeHomeFn
        ? { prepareCodexCatalogProbeHome: this.prepareCodexCatalogProbeHomeFn }
        : {}),
      // Structured chat has no agent CLI hooks, so this projection is what the first-work
      // workspace rename listens to instead of `agentStatus:set`.
      onSessionStatusChanged: (summary, options) => {
        this.onStructuredSessionStatusForMail(summary)
        this.workerAutoReleaseActivity.observeChat(summary)
        this.observeChatWorkerStall(
          summary.sessionId,
          summary.status === 'working' && !summary.stopping
        )
        nameChat(summary, options)
        void maybeAutoRenameWorkspaceOnFirstStructuredTurn(
          summary,
          options,
          firstWorkRenameDeps(this.requireStore(), this)
        )
      },
      ...(this.structuredAgentStatusSinkFn ? { statusSink: this.structuredAgentStatusSinkFn } : {}),
      conversationNaming: nameChat,
      // A closed chat settles the Dispatch it was working, as a closed terminal does.
      onSessionTabHidden: (sessionId) => this.onStructuredSessionTabHidden(sessionId),
      attentionDelivery: createStructuredAttentionMobileDelivery({
        readNotificationSettings: () => this.requireStore().getSettings().notifications,
        readWorkspaceLabels: (scope) =>
          readStructuredAttentionWorkspaceLabels(this.requireStore(), scope),
        isWorkspaceMuted: (scope) => this.isWorkspaceNotificationMuted(scope.workspaceId),
        dispatch: (event) => this.mobileNotifications.dispatch(event),
        reconcile: (state) => this.mobileNotifications.reconcileStructuredPromptAttention(state),
        now: () => Date.now()
      }),
      onTurnAttention: chatWorkerTurnStopReporter(this.workerTurnStopReportDeps),
      // Read per sweep tick from the orchestration database: a worker whose dispatch is open keeps
      // its agent running. No database answers no.
      hasOpenDispatch: (record) =>
        structuredWorkerOwesWork(this.getOrchestrationDbIfAvailable?.() ?? null, record)
    })
  }
}
