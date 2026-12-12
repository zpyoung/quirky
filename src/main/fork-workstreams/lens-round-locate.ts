import type {
  LedgerOrigin,
  LensRoundRecord
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { StageRunState } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { StableErrorCode } from '../../shared/public-rpc/error-contract'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import { workstreamError } from './workstream-escalation-port'

/** A round plus where it is persisted: the Review stage's rounds, or one task-graph checkpoint. */
export type RoundOwner = {
  origin: LedgerOrigin
  checkpointId: string | null
  round: LensRoundRecord
}

export type RoundSelector = { checkpointId?: string; lensId?: string }

/**
 * Refusal with the same wire shape as `workstreamError`, for reasons not yet in
 * WORKSTREAM_ERROR_CODES (rulings_incomplete, fix_packets_*, ...).
 */
export function lensRoundError(
  reason: string,
  message: string,
  code: StableErrorCode = 'conflict',
  data?: Record<string, unknown>
): PublicRpcError {
  return new PublicRpcError(code, reason, [], data, message)
}

export function listRounds(state: StageRunState): RoundOwner[] {
  const reviewRounds = (state.review?.rounds ?? []).map((round): RoundOwner => ({
    origin: 'review',
    checkpointId: null,
    round
  }))
  const checkpointRounds = (state.taskGraph?.checkpoints ?? []).flatMap(
    (checkpoint): RoundOwner[] =>
      checkpoint.round
        ? [{ origin: 'checkpoint', checkpointId: checkpoint.id, round: checkpoint.round }]
        : []
  )
  return [...reviewRounds, ...checkpointRounds]
}

/** The round whose lens is bound to this session, newest first. */
export function roundBySession(state: StageRunState, sessionId: string): RoundOwner | null {
  return (
    listRounds(state)
      .toReversed()
      .find((owner) =>
        Object.values(owner.round.lenses).some((lens) => lens.sessionId === sessionId)
      ) ?? null
  )
}

/** Re-finds a previously located round inside a draft by its stable identity. */
export function resolveOwner(state: StageRunState, ref: RoundOwner): RoundOwner | null {
  return (
    listRounds(state).find(
      (owner) =>
        owner.checkpointId === ref.checkpointId &&
        (owner.checkpointId !== null || owner.round.round === ref.round.round)
    ) ?? null
  )
}

/**
 * The round an orchestrator op acts on: the checkpoint named, else the Review stage's latest
 * round, else the single unclosed checkpoint round (narrowed by lens when given).
 */
export function currentRound(state: StageRunState, selector: RoundSelector): RoundOwner | null {
  const rounds = listRounds(state)
  if (selector.checkpointId !== undefined) {
    return rounds.find((owner) => owner.checkpointId === selector.checkpointId) ?? null
  }
  const review = rounds.filter((owner) => owner.origin === 'review')
  if (review.length > 0) {
    return review.at(-1) ?? null
  }
  const openIds = new Set(
    (state.taskGraph?.checkpoints ?? [])
      .filter((checkpoint) => checkpoint.status !== 'closed')
      .map((checkpoint) => checkpoint.id)
  )
  const candidates = rounds.filter(
    (owner) =>
      owner.checkpointId !== null &&
      openIds.has(owner.checkpointId) &&
      (selector.lensId === undefined || selector.lensId in owner.round.lenses)
  )
  if (candidates.length > 1) {
    throw lensRoundError(
      'checkpoint_ambiguous',
      'More than one checkpoint round is open; pass a checkpointId.',
      'invalid_argument'
    )
  }
  return candidates[0] ?? null
}

export function requireRound(
  state: StageRunState,
  selector: RoundSelector,
  stageName: string
): RoundOwner {
  const owner = currentRound(state, selector)
  if (!owner) {
    throw lensRoundError('lens_round_not_found', `${stageName} has no lens round to act on.`)
  }
  return owner
}

/** Looks the stage up in a draft and refuses when the run or stage moved since validation. */
export function requireDraftStage(
  draft: Workstream,
  runId: string,
  stageId: string
): StageRunState {
  const run = draft.pipelineRun
  if (!run || run.id !== runId || run.status !== 'running') {
    throw workstreamError('pipeline_not_active', 'Pipeline is no longer active.')
  }
  const state = run.stages[stageId]
  if (!state || run.currentStageId !== stageId) {
    throw workstreamError('stage_not_open', `Stage "${stageId}" is no longer the current stage.`)
  }
  return state
}

export function requireDraftRound(state: StageRunState, ref: RoundOwner): RoundOwner {
  const owner = resolveOwner(state, ref)
  if (!owner) {
    throw lensRoundError('lens_round_not_found', 'The lens round changed during this operation.')
  }
  return owner
}
