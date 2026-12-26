import { isDeepStrictEqual } from 'node:util'
import type { LoopAttempt } from '../../shared/fork-loops/loop-checkpoint'
import type { StoredIteration, StoredLoop } from './loop-database'
import type { LoopRecordsDatabase } from './loop-database-write'
import { readSettledDecisions } from './loop-owner-decision-store'
import type { LoopDecisionExecutor, LoopDecisionProposal } from './loop-owner-decisions'

const RESET_NEEDS_APPROVAL = 'a fresh session waits for your approval'

const RESET_KEEPS = [
  'All files in the workspace',
  'The queue and the item in progress',
  'Checkpoints and open findings'
]

/** Pauses the loop until a person has answered; the step it asks about is not taken yet. */
export type ResetQuestion = {
  kind: 'pause'
  reason: 'ask-before-next'
  detail: string
  proposal: LoopDecisionProposal
}

export type ResetAnswer = {
  isApproved: boolean
  objectiveRevision: number
  /** The iteration that had settled last when it was asked. */
  iteration: LoopAttempt
}

/** Asks to end the session of work that is stuck. */
export function resetQuestion({
  loop,
  why,
  iteration,
  resetsLeft
}: {
  loop: StoredLoop
  why: string
  iteration: LoopAttempt | null
  /** Null without a limit. */
  resetsLeft: number | null
}): ResetQuestion {
  const pause = { reason: 'ask-before-next', detail: RESET_NEEDS_APPROVAL } as const
  return {
    kind: 'pause',
    ...pause,
    proposal: {
      kind: 'reset',
      objectiveRevision: loop.objective?.revision ?? 1,
      title: 'Start a fresh session?',
      reason: why,
      evidenceIteration: iteration,
      preview: {
        files: [],
        keeps: RESET_KEEPS,
        cannotUndo: [
          "The session's conversation, which the next one doesn't see",
          resetsLeft === null
            ? 'One fresh start'
            : `One fresh start, which leaves ${Math.max(0, resetsLeft - 1)}`
        ]
      },
      pause
    }
  }
}

/** Approving only records consent: the loop starts the session itself once a person resumes it. */
export const RESET_EXECUTOR: LoopDecisionExecutor = {
  execute: () => Promise.resolve('applied')
}

const APPROVED_STATES = ['applied', 'unknown'] as const

/**
 * What people answered when the loop asked for a fresh session, newest first. A yes the host stopped
 * in is filed as unknown, but the person's consent was stored before that.
 */
export function resetAnswersIn(database: LoopRecordsDatabase): (loopId: string) => ResetAnswer[] {
  return (loopId) =>
    readSettledDecisions(database.connection(), loopId, [...APPROVED_STATES, 'declined']).flatMap(
      ({ request, state }) =>
        request.kind === 'reset' && request.evidenceIteration
          ? [
              {
                isApproved: state !== 'declined',
                objectiveRevision: request.objectiveRevision,
                iteration: request.evidenceIteration
              }
            ]
          : []
    )
}

/** Whether an edit left everything that led to the question about a fresh session as it was. */
export function keepsResetQuestion(before: StoredLoop, after: StoredLoop): boolean {
  const basis = ({ config, objective }: StoredLoop): unknown[] => [
    objective?.revision,
    config.resetApproval,
    config.noProgress,
    config.agents,
    config.handoff,
    config.referee,
    config.budget?.maxResets
  ]
  return isDeepStrictEqual(basis(before), basis(after))
}

type ResetContext = {
  answers: readonly ResetAnswer[]
  objectiveRevision: number
  /** Every settled iteration of the loop. */
  settled: readonly StoredIteration[]
}

/** Whether a person agreed to end `session` now. An older answer was about other work. */
export function isResetApproved(
  { answers, objectiveRevision, settled }: ResetContext,
  session: number | null
): boolean {
  const last = settled.at(-1)
  return (
    last !== undefined &&
    // work from before the plan was set names no session
    (last.agentSession ?? session) === session &&
    answers.some(
      ({ isApproved, iteration, ...answer }) =>
        isApproved &&
        answer.objectiveRevision === objectiveRevision &&
        iteration.n === last.n &&
        iteration.attempt === last.attempt
    )
  )
}

/** Whether a person said no since the last gain. It holds for every agent until then. */
export function wasResetDeclined(
  { answers, objectiveRevision, settled }: ResetContext,
  lastGainN: number | null
): boolean {
  return answers.some(
    ({ isApproved, iteration, ...answer }) =>
      !isApproved &&
      answer.objectiveRevision === objectiveRevision &&
      (lastGainN === null || lastGainN <= iteration.n) &&
      settled.some(({ n, attempt }) => n === iteration.n && attempt === iteration.attempt)
  )
}
