import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { isRaceOpen } from '../../shared/fork-loops/loop-race'
import { structuralValuesEqual } from '../../shared/structural-value-equality'
import { LoopStoreError, type StoredLoop } from './loop-database'
import { raceInputsOf } from './loop-race-inputs'
import type { StoredRace } from './loop-race-records'
import { mayStillWork } from './loop-workspace-writers'

const ANSWER_FIRST = {
  'needs-choice':
    'The last race waits for your choice. Apply a result or keep your files, then resume.',
  conflict:
    'Files changed while the last race ran, so nothing was applied. Answer the race, then resume.',
  interrupted: 'The last race broke off. Check its saved results or keep your files, then resume.'
} as const
const PROTECTED_PATH_FIRST =
  'This loop changed a protected path. Review the change and resume the loop before you start a race.'
const AGENT_MAY_WORK =
  "This loop's agent may still be running. Close its tab and resume the loop before you start a race."
const PAUSE_FIRST = 'Pause the loop first.'
const STOP_FIRST = 'Stop the race first. Its results are judged by the settings it started with.'

/** A resume may not work on files that an answer to the race would still replace. */
export function assertRaceLetsResume(race: Pick<StoredRace, 'state'> | null): void {
  switch (race?.state) {
    case 'needs-choice':
    case 'conflict':
    case 'interrupted':
      throw new LoopStoreError('loop_decision_required', ANSWER_FIRST[race.state])
    case 'applying':
      throw new LoopStoreError(
        'loop_invalid_transition',
        'Quirky is still applying a result of the race. Try again in a moment.'
      )
    default:
  }
}

/** While a race is open, nothing it is judged by may change. */
export function assertRaceLetsEdit(
  race: Pick<StoredRace, 'state'> | null,
  before: LoopConfig,
  after: LoopConfig
): void {
  const judgedBy = ({
    adaptive,
    protectedPaths,
    checkpoints,
    handoff,
    race: settings
  }: LoopConfig) => ({
    adaptive,
    protectedPaths: protectedPaths ?? [],
    outputs: checkpoints?.outputs ?? [],
    inputs: raceInputsOf(handoff),
    settings
  })
  if (race && isRaceOpen(race) && !structuralValuesEqual(judgedBy(before), judgedBy(after))) {
    throw new LoopStoreError('loop_invalid_transition', STOP_FIRST)
  }
}

/**
 * What only a resume may settle, because a person sees there what they agree to. Asking for a race
 * on a paused loop also starts the loop, so it must not be a way round.
 */
export function assertPauseLetsRace(loop: StoredLoop): void {
  if (loop.state !== 'paused') {
    return
  }
  if (loop.pauseReason === 'protected-path') {
    throw new LoopStoreError('loop_decision_required', PROTECTED_PATH_FIRST)
  }
  if (mayStillWork(loop)) {
    throw new LoopStoreError('loop_invalid_transition', AGENT_MAY_WORK)
  }
}

/** Files are only replaced, or checked again, while the loop itself does nothing. */
export function assertIdleForAnswer({ state }: Pick<StoredLoop, 'state'>): void {
  if (state === 'running' || state === 'needs-you') {
    throw new LoopStoreError('loop_invalid_transition', PAUSE_FIRST)
  }
}
