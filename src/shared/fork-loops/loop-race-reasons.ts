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

export type RaceReasonCode = keyof typeof RACE_REASONS

const CODE_BY_REASON = new Map<string, string>(
  Object.entries(RACE_REASONS).map(([code, reason]) => [reason, code])
)

function isRaceReasonCode(code: string | undefined): code is RaceReasonCode {
  return code !== undefined && Object.hasOwn(RACE_REASONS, code)
}

/** Null for a reason that says more than a fixed sentence, or that another version wrote. */
export function raceReasonCode(reason: string): RaceReasonCode | null {
  const code = CODE_BY_REASON.get(reason)
  return isRaceReasonCode(code) ? code : null
}
