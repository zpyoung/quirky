import type { DecisionStatus } from '../contracts/workstreams-decision-status-v1'
import { withinScopeSyncDeadline } from '../scope-sync-deadline'
import type { PipelineRunRecord, StageDecisionRecord } from './run-state'
import type { WorkstreamsScopePort } from './scope-port'

const WAIT_READ_MS = 2_000

export type StageWait = DecisionStatus & { stageId: string }

type OpenQuestions = {
  decisions: Pick<StageDecisionRecord, 'state' | 'correlationId'>[]
  filing?: { decision: { correlationId: string } } | null
}

type WaitingRun = Pick<
  PipelineRunRecord,
  'projectKey' | 'scopeId' | 'status' | 'currentStageId'
> & { stages: Record<string, OpenQuestions> }

/** Who answers the current stage's open question next, or null. A run is never held up by it. */
export async function readStageWait(
  scope: Pick<WorkstreamsScopePort, 'decisionStatus'>,
  run: WaitingRun | null
): Promise<StageWait | null> {
  const stageId = run?.status === 'running' ? run.currentStageId : null
  const state = stageId ? run?.stages[stageId] : undefined
  const correlationId =
    state?.decisions.find((decision) => decision.state === 'pending')?.correlationId ??
    state?.filing?.decision.correlationId
  if (!run || !stageId || !correlationId) {
    return null
  }
  try {
    const result = await withinScopeSyncDeadline(Date.now() + WAIT_READ_MS, () =>
      scope.decisionStatus(run.projectKey, {
        scopeId: run.scopeId,
        correlationIds: [correlationId]
      })
    )
    const decision =
      result.status === 'read'
        ? result.decisions.find((entry) => entry.correlationId === correlationId)
        : undefined
    return decision ? { ...decision, stageId } : null
  } catch {
    // an older or unapproved Workstreams, a lost scope or a slow reply all read the same.
    return null
  }
}
