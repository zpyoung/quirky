import type {
  GateRecord,
  LensRoundRecord,
  ReviewRunState
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { Decision } from '../../shared/fork-workstreams/workstream-decision-types'
import type { PipelineStage } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { PipelineEffect, PipelineRuntimeContext } from './pipeline-context'
import { findStageAndState } from './pipeline-stage-helpers'
import { evaluateReviewRound } from './review-stage-exit'
import { needsFixPacket } from './rulings-ledger'
import { runInBackground, runTaskGraphPass, stageKindSeams } from './stage-kind-runtime'
import { applyStalledSettlement } from './task-graph-ops'
import type { UserAnswer } from './workstream-decision-records'

export type StageKindSettledEffect = Extract<PipelineEffect, { kind: 'stage-kind-settled' }>

const IN_FLIGHT_PACKET_STATUSES: ReadonlySet<string> = new Set(['pending', 'running', 'accepted'])

/** The follow-up a settled decision needs from the stage kinds, or null when it needs none. */
export function stageKindSettlementEffect(
  stage: PipelineStage,
  decision: Decision,
  choice: UserAnswer
): StageKindSettledEffect | null {
  const decisionKind = decision.stage?.kind
  if (!decisionKind) {
    return null
  }
  const taskGraphFollowUp = stage.kind === 'task-graph'
  const reviewFollowUp =
    stage.kind === 'review' && decisionKind === 'round-cap' && choice.optionId === 'more-rounds'
  return taskGraphFollowUp || reviewFollowUp
    ? { kind: 'stage-kind-settled', stageId: stage.id, decisionKind, optionId: choice.optionId }
    : null
}

/** Applies what a settled stage decision means for the stage, then lets the stage move again. */
export function onStageKindDecisionSettled(
  ctx: PipelineRuntimeContext,
  wsId: string,
  effect: StageKindSettledEffect
): void {
  const { stageId, decisionKind, optionId } = effect
  runInBackground(ctx, `${decisionKind} settlement for ${stageId}`, async () => {
    const run = ctx.deps.workstreams.get(wsId).workstream.pipelineRun
    if (run?.definition.stages.find((stage) => stage.id === stageId)?.kind === 'review') {
      await evaluateReviewRound(ctx, wsId, stageId, stageKindSeams(ctx).review)
      return
    }
    if (decisionKind === 'stage-stalled' && optionId !== null) {
      await applyStalledSettlement(ctx, wsId, stageId, optionId)
    }
    await runTaskGraphPass(ctx, wsId, stageId)
  })
}

function latestGatesGreen(review: ReviewRunState): boolean {
  const latest = new Map<string, GateRecord>()
  for (const gate of [review.entryGate, ...review.gates]) {
    if (gate) {
      latest.set(gate.memberKey, gate)
    }
  }
  return latest.size > 0 && [...latest.values()].every((gate) => gate.result === 'passed')
}

function roundHasAcceptedFindings(
  workstream: Workstream,
  stageId: string,
  round: LensRoundRecord
): boolean {
  const reported = new Set(
    Object.values(round.lenses).flatMap(
      (lens) => lens.report?.findings.map((finding) => finding.id) ?? []
    )
  )
  return (workstream.rulingsLedger ?? []).some(
    (entry) => entry.stageId === stageId && needsFixPacket(entry) && reported.has(entry.finding.id)
  )
}

/**
 * Whether a Review round can be evaluated now: fully ruled, no fix packet in flight, the latest
 * gates green, and, when nothing was packeted, no accepted finding still waiting for its packet.
 */
export function isReviewRoundReady(workstream: Workstream, stageId: string): boolean {
  const run = workstream.pipelineRun
  const found = run ? findStageAndState(run, stageId) : null
  const review = found?.stage.kind === 'review' ? found.state.review : null
  const round = review?.rounds.at(-1)
  if (!review || !round?.rulingsComplete) {
    return false
  }
  if (
    !Object.values(round.lenses).every((lens) => lens.status === 'reported') ||
    round.fixPackets.some((packet) => IN_FLIGHT_PACKET_STATUSES.has(packet.record.status))
  ) {
    return false
  }
  if (round.fixPackets.length === 0 && roundHasAcceptedFindings(workstream, stageId, round)) {
    return false
  }
  return latestGatesGreen(review)
}

/** Evaluates a Review round in the background when it is ready; the hook a fix-batch merge calls too. */
export function scheduleReviewEvaluation(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string
): void {
  if (!isReviewRoundReady(ctx.deps.workstreams.get(wsId).workstream, stageId)) {
    return
  }
  runInBackground(ctx, `review evaluation for ${stageId}`, () =>
    evaluateReviewRound(ctx, wsId, stageId, stageKindSeams(ctx).review)
  )
}
