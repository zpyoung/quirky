import { randomUUID } from 'node:crypto'
import type { PipelineStage } from '../domain/pipeline-schema'
import type {
  PipelineRunRecord,
  StageDecisionFiling,
  StageDecisionKind,
  StageDecisionRecord,
  StageRunState
} from './run-state'
import type { PipelineRunStore } from './run-store'
import type { WorkstreamsScopePort } from './scope-port'
import { decisionOptionsFor } from './skip-evaluator'
import { stageDecisionTitle } from './stage-approval-text'
import { withdrawEscalation } from './stage-referee'

type DecisionBinding = Pick<StageDecisionRecord, 'inputs' | 'covers' | 'gone' | 'ownerOnly'>

/** Puts the question on the run, for the caller to commit before anything is sent. */
export function prepareStageFiling(
  run: PipelineRunRecord,
  stage: PipelineStage,
  kind: StageDecisionKind,
  body: string,
  degradedReasons: string[],
  nowIso: string,
  binding: DecisionBinding,
  revision: number
): void {
  const state = run.stages[stage.id]!
  state.status = 'waiting-on-you'
  state.filing = {
    // the revision makes the id new, so a refused id is never asked again.
    operationId: `dec_${run.runId}_${stage.id}_${revision}_${kind}`,
    title: stageDecisionTitle(stage, kind),
    body,
    decision: {
      correlationId: `corr_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
      kind,
      round: stage.rounds ? state.round : null,
      at: nowIso,
      degradedReasons,
      ...binding
    }
  }
}

/**
 * Asks for a stage decision. The request is saved on the run before it is sent, and an unresolved
 * one is sent again instead of being replaced, so a late or lost reply can't file a second card.
 */
export async function fileStageDecision(
  runs: PipelineRunStore,
  scope: WorkstreamsScopePort,
  run: PipelineRunRecord,
  stage: PipelineStage,
  kind: StageDecisionKind,
  body: string,
  degradedReasons: string[],
  nowIso: string,
  binding: DecisionBinding = {}
): Promise<string> {
  const latest = runs.getRun(run.projectKey, run.runId)
  const state = latest?.stages[stage.id]
  const pending = state?.decisions.find((decision) => decision.state === 'pending')
  if (pending) {
    return pending.decisionId
  }
  if (!latest?.lease) {
    throw new Error('missing_scope_lease')
  }
  if (latest.status !== 'running' || latest.currentStageId !== stage.id || !state) {
    throw new Error('stale_run_revision')
  }
  if (!state.filing) {
    const expected = latest.revision
    latest.revision += 1
    latest.updatedAt = nowIso
    prepareStageFiling(latest, stage, kind, body, degradedReasons, nowIso, binding, latest.revision)
    runs.commitRun(latest, expected)
  }
  return sendStageFiling(runs, scope, latest, stage, state.filing!, nowIso)
}

/** Turns the saved request into the run's pending decision, once Workstreams has its card. */
export function recordFiledDecision(state: StageRunState, decisionId: string): void {
  if (!state.filing) {
    return
  }
  state.status = 'waiting-on-you'
  state.decisions.push({
    ...state.filing.decision,
    decisionId,
    state: 'pending',
    by: null,
    optionId: null
  })
  state.filing = null
}

/** Sends a saved request and records its reply, if the run is still waiting for that request. */
export async function sendStageFiling(
  runs: PipelineRunStore,
  scope: WorkstreamsScopePort,
  run: PipelineRunRecord,
  stage: PipelineStage,
  filing: StageDecisionFiling,
  nowIso: string
): Promise<string> {
  const { correlationId, kind } = filing.decision
  const lease = run.lease!
  const filed = await scope.requestDecision(run.projectKey, {
    operationId: filing.operationId,
    leaseId: lease.leaseId,
    token: lease.token,
    scopeId: run.scopeId,
    expectedEpoch: run.scopeEpoch,
    correlationId,
    kind,
    // a card that answers for a required stage's changed proof is the owner's, like that stage.
    floor:
      stage.required || filing.decision.covers?.length || filing.decision.ownerOnly
        ? 'required-stage'
        : 'advisory',
    title: filing.title,
    body: filing.body,
    options: decisionOptionsFor(kind)
  })
  // an answer, a stop or another reply may have settled this request while it was in flight.
  const latest = runs.getRun(run.projectKey, run.runId)
  const state = latest?.stages[stage.id]
  if (
    latest?.status === 'running' &&
    latest.currentStageId === stage.id &&
    state?.filing?.decision.correlationId === correlationId
  ) {
    const expected = latest.revision
    if (filed.status === 'filed') {
      recordFiledDecision(state, filed.decisionId)
    } else {
      state.status = stage.rounds ? 'in-round' : 'open'
      state.filing = null
      if (kind === 'progress-stalled') {
        withdrawEscalation(state)
      }
    }
    latest.revision += 1
    latest.updatedAt = nowIso
    runs.commitRun(latest, expected)
  }
  if (filed.status !== 'filed') {
    throw new Error(`decision_refused:${filed.code}`)
  }
  return filed.decisionId
}
