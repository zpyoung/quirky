import type { QuirkyRuntimeService } from './runtime/quirky-runtime'
import type { Store } from './persistence'
import { getEffectiveHooks } from './hooks'
import {
  evaluateWorkspaceCleanup,
  type WorkspaceCleanupEvaluation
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
  // An unattended run never runs repo scripts nobody approved, and never skips the teardown they do.
  // The checkout's own quirky.yaml can add one the repo root lacks.
  if (
    getEffectiveHooks(workspace.repo)?.scripts.archive ||
    getEffectiveHooks(workspace.repo, workspace.ref.path)?.scripts.archive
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

/** Every workspace's verdict, in order. */
export async function decideWorkspaceCleanups(
  runtime: QuirkyRuntimeService,
  workspaces: readonly WorkspaceCleanupWorkspace[],
  now: number
): Promise<WorkspaceCleanupEvaluation[]> {
  const evaluations: WorkspaceCleanupEvaluation[] = []
  for (const workspace of workspaces) {
    evaluations.push(await decideWorkspaceCleanup(runtime, workspace, now))
  }
  return evaluations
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
    if (signal?.aborted) {
      break
    }
    let recheck: { workspace: WorkspaceCleanupWorkspace; evaluation: WorkspaceCleanupEvaluation }
    try {
      const [fresh] = await collectWorkspaceCleanupWorkspaces({
        store,
        runtime,
        globalRules: args.globalRules(),
        now: args.now(),
        worktreeId: workspace.ref.worktreeId,
        signal
      })
      if (!fresh) {
        results.push({
          ref,
          reason,
          outcome: { outcome: 'kept', keepCause: 'git-unknown', keptOnRecheck: true }
        })
        continue
      }
      const [evaluation] = await decideWorkspaceCleanups(runtime, [fresh], args.now())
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
    const outcome = await deleteCheckedWorkspace({
      runtime,
      workspace: recheck.workspace,
      recheck: recheck.evaluation,
      signal
    })
    results.push({ ref, reason, outcome })
  }
  return results
}
