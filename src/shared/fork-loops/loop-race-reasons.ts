/** The fixed sentences a host ends or holds a race with, so a client can say them in its language. */
export const RACE_REASONS = {
  restarted: 'Quirky restarted during the race. Nothing was applied.',
  stopped: 'The race was stopped. Nothing was applied.',
  'loop-ended': 'The loop ended during the race. Nothing was applied.',
  'loop-finished': 'The loop finished before the race could start.',
  'loop-paused': 'The loop paused before the race could start.',
  'not-resumed': "The loop couldn't be resumed, so the race didn't run.",
  'kept-by-person': 'The files were kept as they are.',
  'nothing-better': 'Nothing beat the start.',
  'nothing-checked': 'No worker left a result that could be checked.',
  'better-not-writable':
    "A result beat the start, but Quirky can't write its files into the workspace. Export it instead.",
  'some-unchecked': 'No checked result beat the start, and not every result could be checked.',
  'out-of-time': 'The race ran out of time before every result was checked.',
  'none-started': 'No worker could start.',
  'needs-person': 'The results need a person to choose between them.',
  'paused-first': 'The loop was paused before the result was applied.',
  uncompared:
    'The result was applied, but Quirky stopped before it could tell whether the files are the checked ones.',
  'unchecked-mix':
    'Files changed while the result was applied, so nobody has checked this mix together.'
} as const

/** Why a worktree was kept, and what a worker ends with, when its agent may still run. */
export const RACE_WORKER_UNSEEN = 'nobody saw its agent stop'

/** The fixed reasons a worker of a race ends with, for the same purpose. */
export const RACE_WORKER_REASONS = {
  'time-up': 'its time was used up',
  'no-time-to-start': 'its time was used up before it could start',
  'agent-ended': 'its agent ended by itself',
  'agent-ended-early': 'its agent ended while starting',
  'waits-for-answer': 'its agent is waiting for your answer',
  'race-stopped': 'the race was stopped',
  'loop-paused': 'the loop was paused before it got its prompt',
  'race-ended': 'the race ended first',
  'race-moved-on': 'the race had moved on',
  'race-out-of-time': 'the race ran out of time',
  'quirky-stopped': 'Quirky stopped while it worked',
  'ended-later': 'its agent was only ended later, so its files were not used',
  unseen: RACE_WORKER_UNSEEN
} as const

export type RaceReasonCode = keyof typeof RACE_REASONS
export type RaceWorkerReasonCode = keyof typeof RACE_WORKER_REASONS

function codeOf<Code extends string>(
  reasons: Readonly<Record<Code, string>>,
  reason: string
): Code | null {
  for (const code in reasons) {
    if (reasons[code] === reason) {
      return code
    }
  }
  return null
}

/** Null for a reason that says more than a fixed sentence, or that another version wrote. */
export function raceReasonCode(reason: string): RaceReasonCode | null {
  return codeOf<RaceReasonCode>(RACE_REASONS, reason)
}

export function raceWorkerReasonCode(reason: string): RaceWorkerReasonCode | null {
  return codeOf<RaceWorkerReasonCode>(RACE_WORKER_REASONS, reason)
}
