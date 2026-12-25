import { basename } from 'node:path'
import { agentHookServer } from '../agent-hooks/server'
import { addPRRefreshOutcomeObserver } from '../github/pr-refresh-observers'
import { enqueuePRRefresh } from '../github/pr-refresh-coordinator'
import { validateAutomaticPRRefreshCandidate } from '../ipc/github-repo-routing'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import { splitWorktreeId } from '../../shared/worktree/id'
import type { NotificationDispatchRequest } from '../../shared/notification-settings-types'
import { agentPaneWorkspace } from '../agent-hooks/agent-transition-detector'
import { getAvatarHold } from '../avatar/avatar-hold'
import {
  createAvatarTerminalQuestionReader,
  offerAvatarTerminalQuestion
} from '../avatar/avatar-terminal-questions'
import { getActiveNotificationDeliveryService } from '../notifications/notification-delivery-service'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { onStructuredAgentSessionHostInstalled } from '../runtime/structured-agent-session-runtime'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import {
  describeWorkspace,
  setItemAgentNameReader,
  setWorkspaceLabelReader,
  type WorkspaceLabels
} from './sources/item-origin'
import { ChatPromptSource } from './sources/chat-prompt'
import { ledgerIdentityForAlert } from './sources/ledger-alert-identity'
import { readHostLedger } from './sources/ledger-port'
import { PermissionSource, setPermissionSource, type HooklessWaitAlert } from './sources/permission'
import { PullRequestSource, setPullRequestSource } from './sources/pull-request'
import { hasConfirmedAvatarRule } from '../runtime/rpc/methods/avatar'
import { settleOrphanedApprovals } from '../fork-ask-question-tool/ask-orphaned-approval-settlement'
import {
  AskedPullRequestRecheck,
  settleAsksOfEndedPullRequest,
  type AskedPullRequestLookup
} from '../fork-ask-question-tool/ask-pull-request-settlement'
import { readPullRequestByNumber } from '../github/merged-pr-observation'
import { getLocalProjectGhExecOptions } from '../project-runtime-git-options'
import { getForgeProviderForRepository } from '../source-control/forge-provider'
import { getRepoHostedReviewExecutionHostId } from '../source-control/hosted-review-execution-host'
import { isFolderRepo } from '../../shared/repo-kind'

const PERMISSION_SWEEP_DELAY_MS = 15_000

/** Reads a waited-on pull request in its own repo, so it settles even if no worktree holds its branch. */
function lookUpAskedPullRequest(store: Pick<Store, 'getRepos'>): AskedPullRequestLookup {
  return async ({ repoId, number }) => {
    const repo = store.getRepos().find((candidate) => candidate.id === repoId)
    if (!repo || isFolderRepo(repo)) {
      return null
    }
    const read = await readPullRequestByNumber(repo, number, null, 'background')
    if (read) {
      return read.outcome.kind === 'found'
        ? { state: read.outcome.pr.state, fetchedAt: read.outcome.fetchedAt }
        : null
    }
    const context = {
      repoPath: repo.path,
      executionHostId: getRepoHostedReviewExecutionHostId(repo),
      localGitExecOptions: {
        ...getLocalProjectGhExecOptions(repo),
        admissionTier: 'background' as const
      }
    }
    const forge = await getForgeProviderForRepository(context)
    // the read above already covers GitHub, in origin's repo only
    if (!forge || forge.id === 'github') {
      return null
    }
    const fetchedAt = Date.now()
    const review = await forge.getReviewByNumber({ ...context, number })
    return review ? { state: review.state, fetchedAt } : null
  }
}

/**
 * The project and worktree or folder names a row prints, read from this host's records for a
 * worktree id, a folder workspace id or a scoped workspace key. Null for a workspace it doesn't know.
 */
export function createWorkspaceLabelReader(
  store: Pick<Store, 'getRepo' | 'getWorktreeMeta' | 'getFolderWorkspaces' | 'getProjectGroups'>
): (workspaceId: string) => WorkspaceLabels | null {
  return (workspaceId) => {
    const scope = parseWorkspaceKey(workspaceId)
    if (scope?.type === 'folder') {
      const folder = store.getFolderWorkspaces().find((item) => item.id === scope.folderWorkspaceId)
      if (!folder) {
        return null
      }
      const group = store.getProjectGroups().find((item) => item.id === folder.projectGroupId)
      return {
        projectLabel: group?.name ?? null,
        workspaceLabel: folder.name,
        workspaceKind: 'folder-workspace'
      }
    }
    const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : workspaceId
    const parsed = splitWorktreeId(worktreeId)
    if (!parsed) {
      return null
    }
    return {
      projectLabel: store.getRepo(parsed.repoId)?.displayName ?? null,
      workspaceLabel:
        store.getWorktreeMeta(worktreeId)?.displayName || basename(parsed.worktreePath) || null,
      workspaceKind: 'git'
    }
  }
}

function hooklessWaitRequest(alert: HooklessWaitAlert): NotificationDispatchRequest {
  const { workspaceLabel } = describeWorkspace(alert.worktreeId)
  return {
    source: 'needs-you',
    title: alert.title,
    body: workspaceLabel ? `Waiting in ${workspaceLabel}.` : 'Waiting for your answer.',
    holdKey: alert.holdKey,
    attentionKey: alert.holdKey,
    worktreeId: alert.worktreeId,
    paneKey: alert.paneKey,
    isActiveWorktree: false
  }
}

/** Alerts you to a hookless agent's wait, which no other path announces; a headless host tells its phones directly. */
function alertHooklessWait(runtime: QuirkyRuntimeService, alert: HooklessWaitAlert): void {
  const request = hooklessWaitRequest(alert)
  const service = getActiveNotificationDeliveryService()
  if (service) {
    void Promise.resolve(service.dispatch(request)).catch((error) =>
      console.warn('[needs-you] could not alert a waiting agent', error)
    )
    return
  }
  const identity = ledgerIdentityForAlert(request)
  runtime.dispatchMobileNotification({
    type: 'notification',
    emittedAt: Date.now(),
    source: 'plugin',
    title: request.title ?? alert.title,
    body: request.body ?? '',
    worktreeId: alert.worktreeId,
    attentionKey: alert.holdKey,
    ...(identity ? { needsYouItemId: identity.itemId } : {})
  })
}

function followChatPrompts(chatPrompts: ChatPromptSource): () => void {
  let attached: StructuredAgentSessionHost | null = null
  let detach = (): void => {}
  const attach = (): void => {
    const host = getStructuredAgentSessionHost()
    if (host === attached) {
      return
    }
    detach()
    attached = host
    detach = host
      ? host.subscribeTurnCompletions({
          id: 'needs-you-chat-prompts',
          emit: () => undefined,
          onPrompts: (snapshot) => chatPrompts.reconcile(snapshot)
        })
      : () => {}
  }
  attach()
  const stopWatching = onStructuredAgentSessionHostInstalled(attach)
  return () => {
    stopWatching()
    detach()
  }
}

/**
 * Starts the producers that follow other systems: terminal-agent permission prompts, native chat
 * prompts, and the PR state in the persisted GitHub cache. The rest record from the code that
 * already knows (asks, automation runs, workspace unread flags). Call after the ledger exists and
 * before anything can hold a call for approval, since approvals already open are settled here.
 * Returns a function that stops them.
 */
export function startNeedsYouSources(runtime: QuirkyRuntimeService, store: Store): () => void {
  setWorkspaceLabelReader(createWorkspaceLabelReader(store))
  setItemAgentNameReader((subject) => {
    const address = subject.sessionId
      ? `quirky_session_id:${subject.sessionId}`
      : subject.paneKey
        ? runtime.getTerminalHandleForPaneKey(subject.paneKey)
        : null
    return address ? runtime.orchestrationSenderNames.sender(address).name : null
  })
  try {
    settleOrphanedApprovals(runtime.getAskServices().registry)
  } catch (error) {
    console.warn('[needs-you] could not settle approvals left open by the last run', error)
  }

  const approvalReads = new Set<string>()
  let stopped = false
  const permission = new PermissionSource({
    ledger: readHostLedger,
    readHookRow: (paneKey) => runtime.agentTransitions.latestRow(paneKey),
    workspaceOfRow: (row) => {
      const worktreeId = row.worktreeId ?? runtime.getTerminalWorktreeIdForPaneKey(row.paneKey)
      return worktreeId ? agentPaneWorkspace(worktreeId, row.connectionId) : null
    },
    readTerminalName: (paneKey) => {
      const handle = runtime.getTerminalHandleForPaneKey(paneKey)
      return handle ? runtime.orchestrationSenderNames.sender(handle).name : null
    },
    readApprovalScreen: (paneKey) => {
      const row = runtime.agentTransitions.latestRow(paneKey)
      if (
        !row ||
        !agentHookServer.canAnswerClaudePermission(
          paneKey,
          row.stateStartedAt,
          row.interactivePrompt
        )
      ) {
        return null
      }
      const screen = agentHookServer.readClaudePermissionScreen(paneKey)
      const handle = runtime.getTerminalHandleForPaneKey(paneKey)
      if (screen === null && handle && !approvalReads.has(paneKey)) {
        approvalReads.add(paneKey)
        void runtime
          .readTerminal(handle, { screen: true })
          .then((read) => {
            if (
              !stopped &&
              read.source === 'screen' &&
              runtime.getTerminalHandleForPaneKey(paneKey) === handle &&
              agentHookServer.readClaudePermissionScreen(paneKey) === null
            ) {
              agentHookServer.cacheClaudePermissionScreen(
                paneKey,
                row,
                read.draft?.trim() ? [] : read.tail
              )
            }
          })
          .catch((error) => console.warn('[needs-you] could not read the permission screen', error))
          .finally(() => approvalReads.delete(paneKey))
      }
      return screen
    },
    alertHooklessWait: (alert) => alertHooklessWait(runtime, alert),
    now: Date.now
  })
  setPermissionSource(permission)
  const terminalQuestions = {
    read: createAvatarTerminalQuestionReader({
      row: (paneKey) => runtime.agentTransitions.latestRow(paneKey),
      handle: (paneKey) => runtime.getTerminalHandleForPaneKey(paneKey)
    })
  }
  const stopPermission = runtime.agentTransitions.subscribe((change) => {
    permission.observe(change)
    if (getAvatarHold()?.liveLease()?.avatarHostId === runtime.getRuntimeId()) {
      offerAvatarTerminalQuestion(permission.itemFor(change.paneKey), terminalQuestions)
    }
  })
  const stopPermissionScreens = agentHookServer.subscribeClaudePermissionScreens((paneKey) =>
    permission.itemFor(paneKey)
  )
  const stopPermissionNames = runtime.workspaceLayoutReads.onLayoutOperationCommitted(() =>
    permission.refreshNames()
  )
  for (const row of runtime.getAgentStatusSnapshotFn?.() ?? []) {
    permission.itemFor(row.paneKey)
  }
  const sweep = setTimeout(() => permission.sweepStale(), PERMISSION_SWEEP_DELAY_MS)
  sweep.unref()

  const chatPrompts = new ChatPromptSource({
    ledger: readHostLedger,
    readAgent: (sessionId) =>
      getStructuredAgentSessionHost()?.readStatusSummary(sessionId)?.agent ?? null,
    now: Date.now
  })
  const stopChatPrompts = followChatPrompts(chatPrompts)

  const pullRequests = new PullRequestSource({
    ledger: readHostLedger,
    listWorktrees: async () =>
      (await runtime.listManagedWorktrees(undefined, Number.MAX_SAFE_INTEGER)).worktrees,
    readRepos: () => store.getRepos(),
    now: Date.now,
    couldApplyAvatarRule: () => {
      const lease = getAvatarHold()?.liveLease()
      // rules live only on the avatar's own host, so another host's avatar may still have one
      if (lease && lease.avatarHostId !== runtime.getRuntimeId()) {
        return true
      }
      return hasConfirmedAvatarRule(runtime)
    },
    onPullRequestMerged: (merged) => {
      try {
        settleAsksOfEndedPullRequest(runtime.getAskServices().registry, merged)
      } catch (error) {
        // the ask database failing to open must not stop Needs you reading the PR cache
        console.warn('[needs-you] could not settle questions about a merged pull request', error)
      }
    }
  })
  const askedPullRequests = new AskedPullRequestRecheck(
    () => runtime.getAskServices().registry,
    lookUpAskedPullRequest(store)
  )
  setPullRequestSource(pullRequests)
  const stopPullRequests = addPRRefreshOutcomeObserver((candidate, outcome) => {
    void pullRequests.observeOutcome(candidate, outcome)
  })
  const refreshPullRequests = (): void => {
    pullRequests.refresh((candidate) => {
      const validated = validateAutomaticPRRefreshCandidate(candidate, store)
      if (validated.kind === 'ok') {
        enqueuePRRefresh(validated.candidate, 'watched', 20)
      }
    })
    void askedPullRequests.sweep().catch((error: unknown) => {
      console.warn('[needs-you] could not recheck pull requests that questions wait on', error)
    })
  }
  void pullRequests.observe(store.getGitHubCache().pr).then(refreshPullRequests)
  const prSweep = setInterval(refreshPullRequests, 2 * 60_000)
  prSweep.unref()

  return () => {
    stopped = true
    clearTimeout(sweep)
    stopPermission()
    stopPermissionScreens()
    stopPermissionNames()
    setPermissionSource(null)
    stopChatPrompts()
    clearInterval(prSweep)
    stopPullRequests()
    setPullRequestSource(null)
    setWorkspaceLabelReader(null)
    setItemAgentNameReader(null)
  }
}
