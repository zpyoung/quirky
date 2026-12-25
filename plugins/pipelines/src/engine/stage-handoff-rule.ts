import type { HandoffChoice } from '@quirky/plugin-sdk/handoff'
import type { PipelineStage } from '../domain/pipeline-schema'
import { authorSide, type StageSide } from '../domain/stage-sides'
import { currentBrokenProof } from './broken-proof'
import type { PipelineRunRecord, StageRunState, StageSessionBinding } from './run-state'
import {
  answersForAnotherAgent,
  answersSinceLastStart,
  asksForAuthor,
  isAboutTheWork
} from './stage-owner-answers'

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
  return (
    session.endedAt !== null &&
    !wasHandedOver(state, session) &&
    // a card about its work was filed for what it handed over.
    !state.decisions.some(
      (decision) =>
        isAboutTheWork(decision) &&
        !decision.notApplied &&
        (decision.startWhenSettled
          ? decision.startWhenSettled === session.handoff?.id
          : decision.sessionsWhenSettled === state.sessions.indexOf(session) + 1)
    )
  )
}

function inOrder<T extends { attempt: number }>(failures: T[]): T[] {
  return failures.sort((a, b) => a.attempt - b.attempt)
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
  const failed = state.gateResults.filter(
    ({ outcome, reason }) =>
      outcome === 'failed' && reason !== 'missing_verdict' && reason !== 'reviewed_on_dirty_tree'
  )
  const broken = (state.brokenProof ?? []).filter(({ reason }) => reason !== 'proof_unconfirmed')
  const failures = broken.length > 0 ? inOrder([...failed, ...broken]) : failed
  const failedCommits = failures.flatMap((result) =>
    result.memberKey === memberKey && result.inputFingerprint ? [result.inputFingerprint] : []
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

function sideAfter(
  stage: PipelineStage,
  state: StageRunState,
  last: StageSessionBinding
): StageSide {
  const author = authorSide(stage)
  const hasReviewer = stage.gate.kind === 'reviewer' || author === 'fix'
  if (last.role !== 'check') {
    return hasReviewer ? 'check' : author
  }
  const needsAuthor =
    stage.gate.kind !== 'reviewer' ||
    hasRejected(state, last) ||
    currentBrokenProof(state).length > 0 ||
    state.gateResults.some(
      ({ reason, attempt }) => reason === 'workspace_dirty' && attempt === state.attempts
    )
  return needsAuthor ? author : 'check'
}

/**
 * The session a one-off stage that uses handoffs needs in place of its last one: after a failed check,
 * an answer about its work, or a session that was lost. Null while the last one is still at work.
 */
export function nextStageSession(
  run: PipelineRunRecord,
  stage: PipelineStage
): { side: StageSide; relaunchOf: string | null; canKeep: boolean } | null {
  const state = run.stages[stage.id]
  const starting = state?.startingHandoff
  if (starting?.unanswered) {
    // its agent may be at work already, so nothing else is decided before it is recorded.
    return { side: starting.role, relaunchOf: starting.relaunchOf, canKeep: false }
  }
  const last = state?.sessions.at(-1)
  if (!state || !last) {
    return null
  }
  const answers = answersForAnotherAgent(state)
  const checked = wasHandedOver(state, last)
  const lost = wasLost(state, last)
  const kept =
    state.keptSession?.attempts === state.attempts &&
    // an agent that was started since then is not the one that was kept.
    last.attempt <= state.attempts &&
    last.endedAt === null
  if (!lost && answers.length === 0 && (!checked || kept)) {
    return null
  }
  const side = answers.some((decision) => asksForAuthor(state, decision))
    ? authorSide(stage)
    : checked || hasRejected(state, last)
      ? sideAfter(stage, state, last)
      : last.role
  return {
    side,
    relaunchOf: lost && answers.length === 0 && side === last.role ? last.sessionId : null,
    // a running agent is sent nothing more, so an answer needs a new one
    canKeep:
      last.endedAt === null &&
      (last.role === 'check') === (side === 'check') &&
      answersSinceLastStart(state).length === 0
  }
}
