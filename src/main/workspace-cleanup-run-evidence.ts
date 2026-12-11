import type { Store } from './persistence'
import type { QuirkyRuntimeService } from './runtime/quirky-runtime'
import { worktreeIdentityKey } from '../shared/worktree/id'
import { scanWorkspaceCleanup } from './ipc/workspace-cleanup-scan'
import type { Repo } from '../shared/repo-types'
import type { Worktree } from '../shared/worktree/types'
import type { RuntimeWorktreePsSummary } from '../shared/runtime-worktree-contracts'
import { LOCAL_EXECUTION_HOST_ID, normalizeExecutionHostId } from '../shared/execution-host'
import {
  WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT,
  type WorkspaceCleanupCandidate
} from '../shared/workspace-cleanup'
import {
  resolveWorkspaceCleanupPolicy,
  type ResolvedWorkspaceCleanupPolicy,
  type WorkspaceCleanupRules
} from '../shared/workspace-cleanup-policy'
import type { WorkspaceCleanupEvaluationInput } from '../shared/workspace-cleanup-evaluation'
import type { WorkspaceCleanupWorkspaceRef } from '../shared/workspace-cleanup-run'
import type { WorkspaceCleanupPaneAgentStates } from './workspace-cleanup-terminal-activity'
import {
  cleanupInputWithoutGit,
  dirtyEditorWorktreeIds,
  isOwnedCleanupSummary,
  listWorkspaceCleanupOwnedRepos,
  needsCleanupGitEvidence,
  withCleanupHostBlockers
} from './workspace-cleanup-host-evidence'
import { shortWorkspaceCleanupBranchName } from './ipc/workspace-cleanup-candidate'
import {
  folderGroupOf,
  folderSiblingsByWorktree,
  summaryIdentity
} from './workspace-cleanup-folder-membership'
import type { WorkspaceCleanupPassProgress } from './workspace-cleanup-pass-progress'
import type { WorkspaceCleanupScanOptions } from './ipc/workspace-cleanup-progress-emitter'

export { listWorkspaceCleanupOwnedRepos } from './workspace-cleanup-host-evidence'

const WORKTREE_PS_LIMIT = 100_000
const LIVE_AGENT_STATES = new Set(['working', 'blocked', 'waiting'])

export type WorkspaceCleanupWorkspace = {
  ref: WorkspaceCleanupWorkspaceRef
  repo: Repo
  policy: ResolvedWorkspaceCleanupPolicy
  input: WorkspaceCleanupEvaluationInput
  paneAgentStates: WorkspaceCleanupPaneAgentStates
  removing: boolean
  instanceId?: string
  /** Its host identity; every workspace here is this host's. */
  identity: string
  /** The host identities of the other worktrees its folder workspace lists, on any host. */
  folderSiblings: string[]
}

async function scanTargets(
  store: Store,
  runtime: QuirkyRuntimeService,
  worktreeIds: string[],
  signal: AbortSignal | undefined,
  knownLocalWorktrees: NonNullable<WorkspaceCleanupScanOptions['knownLocalWorktrees']>,
  onGitCheck?: () => void
): Promise<Map<string, WorkspaceCleanupCandidate>> {
  const candidates = new Map<string, WorkspaceCleanupCandidate>()
  for (let start = 0; start < worktreeIds.length; start += WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT) {
    const batch = worktreeIds.slice(start, start + WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT)
    // Re-stat activity: a time rule must not fire on a stale persisted stamp.
    const result = await scanWorkspaceCleanup(
      store,
      { worktreeIds: batch, refreshActivity: true },
      // Without the orchestration store the scan can't prove a worker was released.
      {
        signal,
        checkPrunableRegistrations: true,
        onGitCheck,
        knownLocalWorktrees,
        getOrchestrationDb: () => runtime.getExistingOrchestrationDb()
      }
    )
    for (const candidate of result.candidates) {
      // A same-id repo row on another host scans too; only this host's checkout is evidence here.
      if (normalizeExecutionHostId(candidate.executionHostId) === LOCAL_EXECUTION_HOST_ID) {
        candidates.set(candidate.worktreeId, candidate)
      }
    }
  }
  return candidates
}

function groupCleanupGitTargets(
  eligible: string[],
  summaries: readonly RuntimeWorktreePsSummary[],
  siblingsOf: (summary: RuntimeWorktreePsSummary) => string[]
): string[][] {
  const byIdentity = new Map(summaries.map((summary) => [summaryIdentity(summary), summary]))
  const byId = new Map(summaries.map((summary) => [summary.worktreeId, summary]))
  const remaining = new Set(eligible)
  const groups: string[][] = []
  for (const id of eligible) {
    if (!remaining.delete(id)) {
      continue
    }
    const group = [id]
    for (const sibling of siblingsOf(byId.get(id)!)) {
      const row = byIdentity.get(sibling)
      if (row && remaining.delete(row.worktreeId)) {
        group.push(row.worktreeId)
      }
    }
    groups.push(group)
  }
  return groups
}

/** Every workspace this process owns, with the evidence the evaluator reads; one id narrows it to a re-check of that workspace. */
export async function collectWorkspaceCleanupWorkspaces(args: {
  store: Store
  runtime: QuirkyRuntimeService
  globalRules: WorkspaceCleanupRules
  now: number
  worktreeId?: string
  signal?: AbortSignal
  progress?: WorkspaceCleanupPassProgress
}): Promise<WorkspaceCleanupWorkspace[]> {
  const { store, runtime, globalRules, now, worktreeId, signal } = args
  const repos = listWorkspaceCleanupOwnedRepos(store)
  const policies = new Map<string, ResolvedWorkspaceCleanupPolicy>()
  for (const repo of repos.values()) {
    policies.set(
      repo.id,
      resolveWorkspaceCleanupPolicy({ workspaceCleanupPolicy: globalRules }, repo)
    )
  }
  const knownLocalWorktrees = new Map<
    string,
    { repoPath: string; repoAddedAt: number; rows: Worktree[] }
  >()
  const ps = await runtime.getWorktreePs(WORKTREE_PS_LIMIT, true, false, (rows) => {
    for (const row of rows) {
      const repo = repos.get(row.repoId)
      if (!repo || normalizeExecutionHostId(row.hostId) !== LOCAL_EXECUTION_HOST_ID) {
        continue
      }
      const existing = knownLocalWorktrees.get(row.repoId)
      if (existing) {
        existing.rows.push(row)
      } else {
        knownLocalWorktrees.set(row.repoId, {
          repoPath: repo.path,
          repoAddedAt: repo.addedAt,
          rows: [row]
        })
      }
    }
  })
  if (ps.truncated) {
    throw new Error('Could not list every workspace on this host.')
  }
  const folderSiblingsOf = folderSiblingsByWorktree(store, ps.worktrees)
  const owned = ps.worktrees.filter((summary) => isOwnedCleanupSummary(summary, repos))
  const summaries =
    worktreeId === undefined ? owned : folderGroupOf(owned, worktreeId, folderSiblingsOf)
  const eligible = summaries
    .filter((summary) => needsCleanupGitEvidence(summary, policies.get(summary.repoId)!.rules, now))
    .map((summary) => summary.worktreeId)
  const gitTargets = args.progress
    ? worktreeId === undefined
      ? args.progress.selectInitial(groupCleanupGitTargets(eligible, summaries, folderSiblingsOf))
      : args.progress.takeRecheck(eligible)
    : eligible
  const candidates = await scanTargets(
    store,
    runtime,
    gitTargets,
    signal,
    knownLocalWorktrees,
    () => args.progress?.noteGitCheck(worktreeId !== undefined)
  )
  const dirtyEditors = dirtyEditorWorktreeIds(store, runtime)
  const scanned = new Set(gitTargets)
  const page =
    args.progress && worktreeId === undefined && eligible.length > scanned.size
      ? summaries.filter((summary) => scanned.has(summary.worktreeId))
      : summaries
  return page.map((summary) => {
    const repo = repos.get(summary.repoId)!
    const candidate = candidates.get(summary.worktreeId)
    const agentLive = summary.agents.some((agent) => LIVE_AGENT_STATES.has(agent.state))
    const paneAgentStates = new Map(summary.agents.map((agent) => [agent.paneKey, agent.state]))
    // A target Git no longer lists carries no evidence, so it can only be kept.
    const baseInput: WorkspaceCleanupEvaluationInput = candidate
      ? candidate
      : scanned.has(summary.worktreeId)
        ? { ...cleanupInputWithoutGit(summary), blockers: ['git-status-error'] }
        : cleanupInputWithoutGit(summary)
    const input = withCleanupHostBlockers(
      baseInput,
      summary,
      agentLive,
      dirtyEditors.has(worktreeIdentityKey(summary.worktreeId))
    )
    return {
      ref: {
        worktreeId: summary.worktreeId,
        ...(candidate?.executionHostId ? { executionHostId: candidate.executionHostId } : {}),
        repoId: repo.id,
        repoName: repo.displayName,
        displayName: summary.displayName,
        branch: shortWorkspaceCleanupBranchName(summary.branch),
        path: summary.path
      },
      repo,
      policy: policies.get(summary.repoId)!,
      input,
      paneAgentStates,
      removing: summary.removing === true,
      instanceId: summary.worktreeInstanceId,
      identity: summaryIdentity(summary),
      folderSiblings: folderSiblingsOf(summary)
    }
  })
}
