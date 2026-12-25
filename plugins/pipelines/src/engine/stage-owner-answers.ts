import type {
  MemberGateCheckResult,
  StageDecisionKind,
  StageDecisionRecord,
  StageRunState
} from './run-state'

/** These ask how to start an agent, not what its work should be. */
const ABOUT_A_START: Partial<Record<StageDecisionKind, true>> = {
  'cast-fallback': true,
  'missing-skill': true,
  'handoff-paused': true,
  'relaunches-exhausted': true
}
const GOES_ON: Record<string, true> = {
  'more-rounds': true,
  'keep-trying': true,
  retry: true,
  'go-on': true
}

export function isAboutTheWork({ kind }: StageDecisionRecord): boolean {
  return !Object.hasOwn(ABOUT_A_START, kind)
}

/** Sent back with the option, or in the owner's own words without choosing one. */
export function sendsBack(decision: StageDecisionRecord): boolean {
  return (
    isAboutTheWork(decision) && (decision.optionId === 'send-back' || decision.optionId === null)
  )
}

/** A repeated start can be recorded after an answer it didn't include. */
export function answersSinceLastStart({
  decisions,
  sessions
}: StageRunState): StageDecisionRecord[] {
  return decisions.filter(
    ({ decisionId, state, sessionsWhenSettled }) =>
      state === 'settled' &&
      sessionsWhenSettled !== undefined &&
      sessions
        .slice(sessionsWhenSettled)
        .every(({ handoff }) => handoff && !handoff.steering.includes(decisionId))
  )
}

/** The answers that another agent has to act on, with or without a handoff. */
export function answersForAnotherAgent(state: StageRunState): StageDecisionRecord[] {
  return answersSinceLastStart(state).filter(
    (decision) =>
      sendsBack(decision) ||
      (isAboutTheWork(decision) && Object.hasOwn(GOES_ON, decision.optionId ?? ''))
  )
}

/** The latest check of the work as it stands; starting a revision opens a new round. */
export function currentCheck(state: StageRunState): MemberGateCheckResult | undefined {
  const last = state.gateResults.at(-1)
  return last?.round === state.round ? last : undefined
}

/** Keep trying leaves the work as it is when it only lacks a review, and More rounds depends on the last one. */
export function asksForAuthor(state: StageRunState, decision: StageDecisionRecord): boolean {
  return (
    sendsBack(decision) ||
    (decision.optionId !== 'more-rounds' && currentCheck(state)?.reason !== 'missing_verdict')
  )
}
