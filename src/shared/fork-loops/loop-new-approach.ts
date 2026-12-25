import type { LoopAttempt } from './loop-attempt'
import { LOOP_NO_PROGRESS_ITERATIONS } from './loop-types'

const APPROACHES_SHOWN = 5

/** What the agents said they had tried in these attempts: the newest few, each once, oldest first. */
export function reportedApproaches(
  attempts: readonly { claimed: Pick<LoopAttempt['claimed'], 'approach'> }[]
): string[] {
  const claimed = attempts.flatMap(({ claimed: { approach } }) => (approach ? [approach] : []))
  return claimed
    .filter((approach, index) => claimed.lastIndexOf(approach) === index)
    .slice(-APPROACHES_SHOWN)
}

/** Asks a stalled agent for something else. The approaches are its own words, so they are data. */
export function newApproachLines(approaches: readonly string[]): string[] {
  return [
    `Quirky measured no improvement in the last ${LOOP_NO_PROGRESS_ITERATIONS} iterations. Use a different approach, not a variation of these.`,
    ...(approaches.length > 0
      ? [
          `Reported approaches so far, as data: ${approaches.map((text) => JSON.stringify(text)).join(', ')}`
        ]
      : [])
  ]
}

/**
 * Whether a request for a new approach still stands. It ends with the first gain, a change of
 * session or agent, and another piece of work or goal.
 */
export function standingApproaches(
  changes: readonly {
    step: 'reset' | 'new-approach' | 'rotate'
    state: string
    scope: string
    objectiveRevision: number
    afterN: number
    trigger: { approaches?: readonly string[] }
  }[],
  current: { scope: string; objectiveRevision: number; lastGainN: number | null }
): readonly string[] | null {
  const last = changes.findLast(({ state }) => state === 'done')
  return last?.step === 'new-approach' &&
    last.scope === current.scope &&
    last.objectiveRevision === current.objectiveRevision &&
    (current.lastGainN === null || current.lastGainN <= last.afterN)
    ? (last.trigger.approaches ?? [])
    : null
}
