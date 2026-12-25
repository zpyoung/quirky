import type { PipelineStage } from '../domain/pipeline-schema'
import type { StageRunState, StageStartRequest } from './run-state'

/** Asks of one start, about a minute apart, before it is settled without an answer. */
export const START_ASK_LIMIT = 5

type StartingHandoff = NonNullable<StageRunState['startingHandoff']>

/** Gives the next start another ID, so it can ask for other settings and text. */
export function abandonUnconfirmedStart(state: StageRunState): void {
  if (state.startingHandoff?.unanswered) {
    delete state.startingHandoff.unanswered
    state.abandonedStarts = (state.abandonedStarts ?? 0) + 1
  }
}

/** Notes who is at work when the agent of an unconfirmed start names it in a report. */
export function noteReport({ startingHandoff }: StageRunState, startId: string | undefined): void {
  if (startingHandoff?.unanswered && startingHandoff.id === startId) {
    startingHandoff.reported = true
  }
}

/** The session of an agent that reported, although no answer ever named it. */
export function sessionWithoutAnswer(
  stage: PipelineStage,
  { attempts }: StageRunState,
  start: StartingHandoff,
  { cast }: StageStartRequest
) {
  return start.reported || start.awaitsReview || start.attempt <= attempts
    ? {
        sessionId: `unconfirmed:${start.id}`,
        surface: stage.interactive ? ('terminal' as const) : ('chat' as const),
        agent: cast.agent,
        model: null,
        startedAt: start.askedAt
      }
    : null
}

export function unconfirmedStartBody(stage: PipelineStage, reason: string): string {
  return [
    `Quirky asked ${START_ASK_LIMIT} times and could not confirm that an agent started on ${stage.name}. The last answer: ${reason.slice(0, 300)}`,
    'One may be at work there. Try again starts another agent in its place, with the current settings.'
  ].join('\n')
}
