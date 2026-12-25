import { operationOutcomeResultV2 } from '../contracts/pipelines-exports-v2'
import type { PipelineRunStore } from '../engine/run-store'
import { sha256Hex } from '../store/pipelines-db'
import { savedAgentRefusal } from './one-off-coordinator'
import { oneOffLaunchState } from './one-off-launch-state'

export function startOutcome(runs: PipelineRunStore, projectKey: string, operationId: string) {
  const receipt = runs.getReceipt<Record<string, unknown>>(projectKey, operationId, 'oneoff.start')
  const refusedReason = receipt?.result?.status === 'refused' ? receipt.result.reason : null
  // a run whose stage agent was refused is saved and stopped; the refusal is the outcome.
  const reason =
    typeof refusedReason === 'string'
      ? refusedReason
      : savedAgentRefusal(runs, projectKey, operationId)
  if (reason !== null) {
    return { status: 'refused' as const, operationId, reason }
  }
  const applied = runs.getAppliedRun(projectKey, `apply_${sha256Hex(operationId).slice(0, 20)}`)
  if (applied) {
    return {
      status: 'committed' as const,
      operationId,
      reference: { kind: 'pipeline-run' as const, runId: applied.runId, scopeId: applied.scopeId }
    }
  }
  if (!receipt?.result) {
    return { status: 'missing' as const, operationId }
  }
  if (receipt.result.status === 'started' && typeof receipt.result.runId === 'string') {
    const run = runs.getRun(projectKey, receipt.result.runId)
    return {
      status: 'committed' as const,
      operationId,
      reference: {
        kind: 'pipeline-run' as const,
        runId: receipt.result.runId,
        ...(run ? { scopeId: run.scopeId } : {})
      }
    }
  }
  return {
    status: 'refused' as const,
    operationId,
    reason: typeof receipt.result.reason === 'string' ? receipt.result.reason : undefined
  }
}

/** Adds what version 2 replies say about a committed run: whether its stage agent is confirmed. */
export function withLaunch(
  runs: PipelineRunStore,
  projectKey: string,
  outcome: ReturnType<typeof startOutcome>
) {
  if (outcome.status !== 'committed') {
    return outcome
  }
  const run = runs.getRun(projectKey, outcome.reference.runId)
  return operationOutcomeResultV2.parse({
    ...outcome,
    launch: oneOffLaunchState(runs, run) ?? { state: 'saved' }
  })
}
