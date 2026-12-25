import type { HandoffChoice } from '@quirky/plugin-sdk/handoff'
import type { PipelineStage } from '../domain/pipeline-schema'
import type { StageSide } from '../domain/stage-sides'
import type { PipelineRunRecord, StageRunState, StageSessionBinding } from './run-state'
import { undeliveredSteering } from './stage-handoff-items'

/** Reviewers and authors never stand in for each other, so each has its own earlier sessions. */
export function earlierSessions(
  state: StageRunState,
  memberKey: string | null,
  side: StageSide
): StageSessionBinding[] {
  return state.sessions.filter(
    (session) =>
      session.memberKey === memberKey && (session.role === 'check') === (side === 'check')
  )
}

/** Work that only lacks a review counts as no attempt, so its number alone doesn't say it. */
function wasHandedOver(state: StageRunState, session: StageSessionBinding): boolean {
  return session.attempt <= state.attempts || session.awaitsReview === true
}

/** A session that ended before its work was handed over and checked. */
export function wasLost(state: StageRunState, session: StageSessionBinding): boolean {
  return session.endedAt !== null && !wasHandedOver(state, session)
}

/** How an adaptive stage chooses when no advice applies. */
export function stageHandoffRule(
  state: StageRunState,
  memberKey: string,
  side: StageSide
): HandoffChoice {
  const earlier = earlierSessions(state, memberKey, side)
  const last = earlier.at(-1)
  if (!last) {
    return { policy: 'clean', reason: 'first_attempt' }
  }
  if (side === 'check') {
    return { policy: 'clean', reason: 'new_review' }
  }
  if (wasLost(state, last)) {
    return { policy: 'evidence-only', reason: 'attempt_unfinished' }
  }
  const failedCommits = state.gateResults.flatMap((result) =>
    result.memberKey === memberKey &&
    result.outcome === 'failed' &&
    result.reason !== 'missing_verdict' &&
    result.inputFingerprint
      ? [result.inputFingerprint]
      : []
  )
  if (failedCommits.length > 1 && failedCommits.at(-1) === failedCommits.at(-2)) {
    return { policy: 'evidence-only', reason: 'no_progress' }
  }
  return earlier.length > 1
    ? { policy: 'handoff', reason: 'check_failed_again' }
    : { policy: 'continue', reason: 'making_progress' }
}

/** As in the gate, a reviewer's last verdict on the member is the one that counts. */
function hasRejected(state: StageRunState, session: StageSessionBinding): boolean {
  return (
    session.role === 'check' &&
    state.verdicts.findLast(
      ({ memberKey, attempt, round }) =>
        memberKey === session.memberKey &&
        (attempt ?? 0) >= session.attempt &&
        round >= (session.round ?? state.round)
    )?.status === 'fail'
  )
}

/** The owner can allow another round before the reviewer that used up the last one hands over. */
function isRoundOver({ decisions }: StageRunState, { role, round }: StageSessionBinding): boolean {
  return (
    role === 'check' &&
    decisions.some(
      (decision) =>
        decision.optionId === 'more-rounds' && round !== null && (decision.round ?? -1) >= round
    )
  )
}

function sideAfter(
  stage: PipelineStage,
  state: StageRunState,
  last: StageSessionBinding
): StageSide {
  const author = stage.rounds?.mode === 'check-then-fix' ? 'fix' : 'work'
  const hasReviewer = stage.gate.kind === 'reviewer' || author === 'fix'
  if (last.role !== 'check') {
    return hasReviewer ? 'check' : author
  }
  const needsAuthor =
    stage.gate.kind !== 'reviewer' ||
    hasRejected(state, last) ||
    state.gateResults.some(
      ({ reason, attempt }) => reason === 'workspace_dirty' && attempt === state.attempts
    )
  return needsAuthor ? author : 'check'
}

/**
 * The session a one-off stage that uses handoffs needs in place of its last one: after a failed check,
 * an answer that sent it back or allowed another round, or a session that was lost. Null while the
 * last one is still at work.
 */
export function nextStageSession(
  run: PipelineRunRecord,
  stage: PipelineStage
): { side: StageSide; relaunchOf: string | null; canKeep: boolean } | null {
  const state = run.stages[stage.id]
  const last = state?.sessions.at(-1)
  if (!state || !last) {
    return null
  }
  const checked = wasHandedOver(state, last)
  const author: StageSide = stage.rounds?.mode === 'check-then-fix' ? 'fix' : 'work'
  const sentBack = undeliveredSteering(state, last.memberKey, author).some(
    ({ optionId }) => optionId === 'send-back'
  )
  const lost = wasLost(state, last)
  const roundOver = isRoundOver(state, last)
  const kept = state.keptSession?.attempts === state.attempts && last.endedAt === null
  if (!lost && !sentBack && !roundOver && (!checked || kept)) {
    return null
  }
  const side =
    checked || hasRejected(state, last)
      ? sideAfter(stage, state, last)
      : sentBack
        ? author
        : last.role
  return {
    side,
    relaunchOf: lost && !sentBack && !roundOver && side === last.role ? last.sessionId : null,
    // a running agent is sent nothing more, so an answer needs a new one
    canKeep:
      !sentBack &&
      !roundOver &&
      last.endedAt === null &&
      (last.role === 'check') === (side === 'check') &&
      undeliveredSteering(state, last.memberKey, side).length === 0
  }
}
