import type { ScopeLease, ScopeSnapshot } from '../contracts/workstreams-scope-v1'
import { sha256Hex } from '../store/pipelines-db'
import { openInteractiveStage } from './interactive-stage'
import { commitAppliedPipelineRun, type PipelineApplyInput } from './pipeline-apply-commit'
import type { PipelineEngine, PipelineEngineDeps } from './pipeline-engine'
import { releaseFailedPipelineStart } from './pipeline-startup'
import type { PipelineRunRecord } from './run-state'
import type { WorkstreamsScopePort } from './scope-port'

type ApplyDeps = PipelineEngineDeps & { nowMs: () => number }

/** Applies a pinned pipeline definition to an active Workstream scope. */
export async function applyPipeline(
  engine: PipelineEngine,
  deps: ApplyDeps,
  projectKey: string,
  input: PipelineApplyInput
): Promise<PipelineRunRecord> {
  const prior = deps.runs.getAppliedRun(projectKey, input.operationId)
  if (prior) {
    return prior
  }
  if (deps.runs.getActiveRunByScope(projectKey, input.scopeId)) {
    throw new Error('pipeline_already_active')
  }

  const rollback = deps.runs.getReceipt<ScopeLease>(
    projectKey,
    input.operationId,
    'engine.apply.rollback'
  )
  if (rollback?.result) {
    await releaseFailedPipelineStart(deps.scope, projectKey, input.operationId, rollback.result)
  }

  const storedDef = input.definition ?? deps.library.get(projectKey, input.pipelineId)
  if (!storedDef || !storedDef.valid || !storedDef.definition || storedDef.archivedAt !== null) {
    throw new Error('pipeline_invalid_or_not_found')
  }

  if (
    input.startStageId &&
    !storedDef.definition.stages.some(({ id }) => id === input.startStageId)
  ) {
    throw new Error('unknown_start_stage')
  }

  let snapshot: ScopeSnapshot
  let lease: NonNullable<PipelineRunRecord['lease']>
  if (input.preAcquired) {
    snapshot = input.preAcquired.snapshot
    lease = input.preAcquired.lease
  } else {
    const fetched = await deps.scope.get(projectKey, input.scopeId)
    if (!fetched.found) {
      throw new Error(`scope_${fetched.reason}`)
    }
    if (input.requireCoordinator && !fetched.snapshot.orchestratorSessionId) {
      throw new Error('scope_no_coordinator')
    }
    const acquireRequest = {
      mode: 'attach' as const,
      // a released acquisition receipt cannot be reused for a new startup attempt.
      operationId: `acq_${sha256Hex(rollback?.result ? `${input.operationId}:${rollback.result.leaseId}` : input.operationId).slice(0, 24)}`,
      scopeId: input.scopeId,
      expectedEpoch: fetched.snapshot.lifecycleEpoch,
      expectedMembershipRevision: fetched.snapshot.membershipRevision
    }
    let acquired: Awaited<ReturnType<WorkstreamsScopePort['acquire']>>
    try {
      acquired = await deps.scope.acquire(projectKey, acquireRequest)
    } catch (error) {
      // the provider may have kept a lease whose reply was lost; asking again returns it.
      const kept = await deps.scope.acquire(projectKey, acquireRequest).catch(() => null)
      if (kept?.status === 'acquired') {
        await rollBackStart(deps, projectKey, input.operationId, kept.lease)
      }
      throw error
    }
    if (acquired.status !== 'acquired') {
      throw new Error(`scope_acquire_refused:${acquired.code}`)
    }
    snapshot = acquired.snapshot
    lease = acquired.lease
  }

  try {
    const applied = await commitAppliedPipelineRun(
      deps,
      projectKey,
      input,
      { stored: storedDef, pinned: storedDef.definition },
      snapshot,
      lease
    )
    if (
      input.requireCoordinator &&
      applied.currentStageId &&
      applied.definition.stages.some(
        (stage) => stage.id === applied.currentStageId && stage.interactive
      )
    ) {
      // The run is committed. The background job reconciles the same launch if its answer is lost.
      await openInteractiveStage(engine, deps.scope, applied).catch((error: unknown) => {
        console.error('Could not open interactive stage', applied.runId, error)
      })
      return deps.runs.getRun(projectKey, applied.runId) ?? applied
    }
    return applied
  } catch (error) {
    if (!input.preAcquired && !deps.runs.getAppliedRun(projectKey, input.operationId)) {
      await rollBackStart(deps, projectKey, input.operationId, lease)
    }
    throw error
  }
}

/** Releases a start's lease without ever throwing, so the caller can rethrow the start's own error. */
async function rollBackStart(
  deps: ApplyDeps,
  projectKey: string,
  operationId: string,
  lease: ScopeLease
): Promise<void> {
  try {
    deps.runs.saveReceipt(
      projectKey,
      operationId,
      'engine.apply.rollback',
      'pending',
      { scopeId: lease.scopeId },
      lease,
      deps.nowMs()
    )
  } catch {
    // the release below must still run, or the lease blocks every new press for its hour.
  }
  await releaseFailedPipelineStart(deps.scope, projectKey, operationId, lease).catch(
    () => undefined
  )
}
