import type { PipelineRunRecord } from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { finalizeTerminalRun } from './stage-transitions'

/**
 * Persists a stopped run before releasing its lease, and retries unacknowledged cleanup. A caller
 * who names the revision they saw stops nothing once the run has moved on.
 */
export async function stopPipelineRun(
  runs: PipelineRunStore,
  scope: WorkstreamsScopePort,
  projectKey: string,
  runId: string,
  reason: 'stopped' | 'switched' | 'worktree-removed',
  nowIso: string,
  expectedRevision?: number
): Promise<PipelineRunRecord | null> {
  const run = runs.getRun(projectKey, runId)
  if (!run) {
    return null
  }
  if (expectedRevision !== undefined && expectedRevision !== run.revision) {
    throw new Error('stale_run_revision')
  }
  if (run.status !== 'running') {
    await finalizeTerminalRun(scope, run, runs)
    return run
  }
  const stoppedFrom = run.revision
  run.status = 'stopped'
  run.finishedAt = nowIso
  run.updatedAt = nowIso
  if (run.oneOff) {
    run.oneOff.outcome = reason === 'worktree-removed' ? 'worktree-removed' : 'stopped'
    run.archivedAt = nowIso
  }
  for (const stage of Object.values(run.stages)) {
    for (const decision of stage.decisions) {
      if (decision.state === 'pending') {
        decision.state = 'withdrawn'
      }
    }
    for (const session of stage.sessions) {
      if (session.endedAt === null) {
        session.endedAt = nowIso
        session.outcome = 'stopped'
      }
    }
  }
  run.revision += 1
  runs.commitRun(run, stoppedFrom)
  await finalizeTerminalRun(scope, run, runs)
  return run
}
