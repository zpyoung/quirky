import type { WorkspaceCleanupPassProgress } from './workspace-cleanup-pass-progress'
import type { QuirkyRuntimeService } from './runtime/quirky-runtime'
import type { Store } from './persistence'
import { getEffectiveHooksAsync } from './hooks'
import {
  evaluateWorkspaceCleanup,
  keepFolderWorkspaceSiblings,
  type WorkspaceCleanupEvaluation,
  type WorkspaceCleanupFolderVerdict
} from '../shared/workspace-cleanup-evaluation'
import type { WorkspaceCleanupRules } from '../shared/workspace-cleanup-policy'
import type { WorkspaceCleanupRunRow } from '../shared/workspace-cleanup-run'
import {
  deleteCheckedWorkspace,
  describeRemovalError,
  type RemovalOutcome
} from './workspace-cleanup-checked-deletion'
import {
  collectWorkspaceCleanupWorkspaces,
  type WorkspaceCleanupWorkspace
} from './workspace-cleanup-run-evidence'
import { readWorkspaceCleanupTerminalActivity } from './workspace-cleanup-terminal-activity'
import { keptRunOutcome } from './workspace-cleanup-run-summary'

/** The evaluator's verdict plus the checks only a live host can make; any doubt keeps the workspace. */
async function decideWorkspaceCleanup(
  runtime: QuirkyRuntimeService,
  workspace: WorkspaceCleanupWorkspace,
  now: number
): Promise<WorkspaceCleanupEvaluation> {
  if (workspace.removing) {
    return { action: 'keep', cause: 'removing' }
  }
  const evaluation = evaluateWorkspaceCleanup(workspace.input, workspace.policy, now)
  if (evaluation.action === 'keep') {
    return evaluation
  }
  const { reason } = evaluation
  // Unregistering a missing row must never become approval to remove its folder's other repos.
  if (workspace.input.git.prunableRegistration && workspace.folderSiblings.length > 0) {
    return { action: 'keep', cause: 'folder-workspace-sibling', reason }
  }
  // An unattended run never runs repo scripts nobody approved, and never skips the teardown they do.
  // The checkout's own quirky.yaml can add one the repo root lacks.
  if (
    (await getEffectiveHooksAsync(workspace.repo))?.scripts.archive ||
    (workspace.ref.path !== workspace.repo.path &&
      (await getEffectiveHooksAsync(workspace.repo, workspace.ref.path))?.scripts.archive)
  ) {
    return { action: 'keep', cause: 'archive-script', reason }
  }
  const terminals = await readWorkspaceCleanupTerminalActivity(
    runtime,
    workspace.ref.worktreeId,
    workspace.paneAgentStates
  )
  if (terminals !== 'idle') {
    // Probed only for a would-remove verdict; the evaluator still owns the cause and its priority.
    const blocker = terminals === 'running' ? 'running-terminal' : 'terminal-liveness-unknown'
    return evaluateWorkspaceCleanup(
      { ...workspace.input, blockers: [...workspace.input.blockers, blocker] },
      workspace.policy,
      now
    )
  }
  return evaluation
}

/** Every workspace's verdict, in order; a folder workspace's worktrees go together or not at all. */
export async function decideWorkspaceCleanups(
  runtime: QuirkyRuntimeService,
  workspaces: readonly WorkspaceCleanupWorkspace[],
  now: number
): Promise<WorkspaceCleanupEvaluation[]> {
  const verdicts: WorkspaceCleanupFolderVerdict[] = []
  for (const workspace of workspaces) {
    verdicts.push({
      identity: workspace.identity,
      folderSiblings: workspace.folderSiblings,
      evaluation: await decideWorkspaceCleanup(runtime, workspace, now)
    })
  }
  return keepFolderWorkspaceSiblings(verdicts)
}

export type CleanupRemovalTarget<TRef> = {
  workspace: WorkspaceCleanupWorkspace
  ref: TRef
  reason: NonNullable<WorkspaceCleanupRunRow['reason']>
}

/** Re-reads each workspace's evidence right before its removal and removes it only when it still qualifies. */
export async function removeWorkspacesForCleanup<TRef>(args: {
  runtime: QuirkyRuntimeService
  store: Store
  globalRules: () => WorkspaceCleanupRules
  removals: readonly CleanupRemovalTarget<TRef>[]
  now: () => number
  signal?: AbortSignal
  progress?: WorkspaceCleanupPassProgress
  isCurrentGeneration?: () => boolean
}): Promise<
  { ref: TRef; reason: NonNullable<WorkspaceCleanupRunRow['reason']>; outcome: RemovalOutcome }[]
> {
  const { runtime, store, removals, signal } = args
  const results: {
    ref: TRef
    reason: NonNullable<WorkspaceCleanupRunRow['reason']>
    outcome: RemovalOutcome
  }[] = []
  for (const { workspace, ref, reason } of removals) {
    if (signal?.aborted || args.isCurrentGeneration?.() === false) {
      break
    }
    let recheck: { workspace: WorkspaceCleanupWorkspace; evaluation: WorkspaceCleanupEvaluation }
    try {
      // A folder member is re-read with its folder as listed now: a sibling added since holds it too.
      const [fresh, ...siblings] = await collectWorkspaceCleanupWorkspaces({
        store,
        runtime,
        globalRules: args.globalRules(),
        now: args.now(),
        worktreeId: workspace.ref.worktreeId,
        signal,
        progress: args.progress
      })
      if (
        !fresh ||
        fresh.identity !== workspace.identity ||
        fresh.instanceId !== workspace.instanceId ||
        fresh.repo.path !== workspace.repo.path ||
        fresh.repo.addedAt !== workspace.repo.addedAt ||
        fresh.input.git.prunableRegistration !== workspace.input.git.prunableRegistration
      ) {
        results.push({
          ref,
          reason,
          outcome: { outcome: 'kept', keepCause: 'git-unknown', keptOnRecheck: true }
        })
        continue
      }
      const [evaluation] = await decideWorkspaceCleanups(runtime, [fresh, ...siblings], args.now())
      recheck = { workspace: fresh, evaluation }
    } catch (error) {
      results.push({
        ref,
        reason,
        outcome: { outcome: 'failed', error: describeRemovalError(error) }
      })
      continue
    }
    if (recheck.evaluation.action === 'keep') {
      results.push({
        ref,
        reason,
        outcome: { ...keptRunOutcome(recheck.evaluation), keptOnRecheck: true }
      })
      continue
    }
    if (signal?.aborted || args.isCurrentGeneration?.() === false) {
      break
    }
    const outcome = await deleteCheckedWorkspace({
      runtime,
      workspace: recheck.workspace,
      recheck: recheck.evaluation,
      signal,
      isCurrentGeneration: args.isCurrentGeneration
    })
    results.push({ ref, reason, outcome })
  }
  return results
}
