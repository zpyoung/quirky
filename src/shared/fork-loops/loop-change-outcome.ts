import type { LoopAgentChangeOutcome } from './loop-agent-report'
import type { LoopAttempt } from './loop-attempt'
import { LOOP_NO_PROGRESS_ITERATIONS } from './loop-types'

const MEASURED: ReadonlySet<LoopAttempt['disposition']> = new Set([
  'advanced',
  'unchanged',
  'regressed'
])

/** Whether a change of session, approach or agent helped, from the attempts before the next change. */
export function loopChangeOutcome(
  attemptsSince: readonly (Pick<LoopAttempt, 'disposition'> & {
    /** A review after it closed a finding. */
    closedFinding: boolean
  })[]
): LoopAgentChangeOutcome {
  const isGain = ({ disposition, closedFinding }: (typeof attemptsSince)[number]): boolean =>
    disposition === 'advanced' || closedFinding
  if (attemptsSince.some(isGain)) {
    return 'improved'
  }
  const measured = attemptsSince.filter(({ disposition }) => MEASURED.has(disposition)).length
  if (measured >= LOOP_NO_PROGRESS_ITERATIONS) {
    return 'no-improvement'
  }
  return measured === 0 && attemptsSince.length > 0 ? 'not-measured' : 'none-yet'
}
