import type { DecisionStatus } from '../contracts/workstreams-decision-status-v1'
import { withinScopeSyncDeadline } from '../scope-sync-deadline'
import type { PipelineRunRecord, StageDecisionRecord } from './run-state'
import { ProviderUnavailableError, type WorkstreamsScopePort } from './scope-port'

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

export type StageWaitRead =
  | { state: 'none' }
  | { state: 'read'; wait: StageWait }
  | {
      state: 'unreadable'
      correlationId: string
      reason: 'not_found' | 'scope_denied' | 'unreachable'
    }

function unreadableReason(error: unknown): 'scope_denied' | 'unreachable' {
  const reason =
    error instanceof ProviderUnavailableError
      ? error.reason
      : error instanceof Error
        ? error.message
        : ''
  return reason === 'scope_denied' ? 'scope_denied' : 'unreachable'
}

/** Who answers the current stage's open question next. A run is never held up by it. */
export async function readStageWaitStatus(
  scope: Pick<WorkstreamsScopePort, 'decisionStatus'>,
  run: WaitingRun | null
): Promise<StageWaitRead> {
  const stageId = run?.status === 'running' ? run.currentStageId : null
  const state = stageId ? run?.stages[stageId] : undefined
  const correlationId =
    state?.decisions.find((decision) => decision.state === 'pending')?.correlationId ??
    state?.filing?.decision.correlationId
  if (!run || !stageId || !correlationId) {
    return { state: 'none' }
  }
  try {
    const result = await withinScopeSyncDeadline(Date.now() + WAIT_READ_MS, () =>
      scope.decisionStatus(run.projectKey, {
        scopeId: run.scopeId,
        correlationIds: [correlationId]
      })
    )
    if (result.status === 'unavailable') {
      return { state: 'unreadable', correlationId, reason: result.reason }
    }
    const decision = result.decisions.find((entry) => entry.correlationId === correlationId)
    return decision
      ? { state: 'read', wait: { ...decision, stageId } }
      : { state: 'unreadable', correlationId, reason: 'not_found' }
  } catch (error) {
    return { state: 'unreadable', correlationId, reason: unreadableReason(error) }
  }
}
