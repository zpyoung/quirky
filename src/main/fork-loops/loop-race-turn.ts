import {
  holdWait,
  resolveNextPrompt,
  type DecideNextInput,
  type LoopAction
} from '../../shared/fork-loops/loop-decision-rules'
import { LOOP_NO_PROGRESS_ITERATIONS, type PauseReason } from '../../shared/fork-loops/loop-types'
import { isRaceWaiting } from '../../shared/fork-loops/loop-race'
import { RACE_REASONS } from '../../shared/fork-loops/loop-race-reasons'
import { stallOf } from './loop-agent-director'
import type { LoopAttemptRecorder } from './loop-attempt-recording'
import type { StoredLoop } from './loop-database'
import type { StoredRace } from './loop-race-records'
import type { RaceControl } from './loop-race-runner'
import type { RaceSource } from './loop-race-start'
import type { LoopRaces } from './loop-races'

type LoopRaceDecision = { loop: StoredLoop; input: DecideNextInput; action: LoopAction }

export type LoopRaceHold = Extract<LoopAction, { kind: 'wait' }>

type RacePause = { kind: 'pause'; reason: PauseReason; detail?: string }

/** What a loop's races make of a decision. */
export type LoopRaceDirection =
  /** The decision stays as it is. */
  | { kind: 'proceed' }
  /** A race waits for an answer, and the loop may not work on files it might still replace. */
  | RacePause
  /** Drive the race instead. Without a result the loop pauses for `otherwise`, or goes on. */
  | { kind: 'race'; race: StoredRace; source: RaceSource; otherwise: RacePause | null }

export type LoopRaceTurnEnd =
  /** Decide again. `hasNewFiles` means the last evidence is about files that are gone. */
  { kind: 'go-on'; hasNewFiles: boolean } | RacePause

const PROCEED = { kind: 'proceed' } as const
const WAITS_FOR_ANSWER = { kind: 'pause', reason: 'ask-before-next' } as const

/** Whether the loop would work now, wait to work, or only stop because working got it nowhere. */
function leavesRoomForRace(action: LoopAction): boolean {
  switch (action.kind) {
    case 'start-iteration':
      return true
    case 'wait':
      return action.reason === 'pacing'
    case 'pause':
      // asking before the next iteration was answered by asking for the race
      return (
        stallOf(action) !== null ||
        (action.reason === 'ask-before-next' && action.detail === undefined)
      )
    default:
      return false
  }
}

/** Takes a loop's races at the boundary between two of its iterations. */
export class LoopRaceTurns {
  constructor(
    private readonly deps: {
      races: Pick<
        LoopRaces,
        | 'openRace'
        | 'nextToRun'
        | 'pausedFor'
        | 'raceOnStall'
        | 'mayRaceOnStall'
        | 'run'
        | 'putDown'
        | 'cancelIdle'
        | 'recover'
      >
      attempts: Pick<LoopAttemptRecorder, 'allocationAttempts'>
    }
  ) {}

  /** Whether races can have a say in what this loop does next. */
  concerns({ id, config }: StoredLoop): boolean {
    return config.race !== undefined || this.deps.races.openRace(id) !== null
  }

  /**
   * The wait that keeps a due race from starting while someone uses the loop's terminal, as an
   * iteration would wait: the files they change meanwhile would keep its result from being applied.
   */
  holdBefore({ loop, input, action }: LoopRaceDecision): LoopRaceHold | null {
    const { races } = this.deps
    const mayStart =
      races.nextToRun(loop.id) !== null ||
      (stallOf(action) !== null && races.mayRaceOnStall(loop.id) && this.isMeasuredStall(loop))
    const wait = mayStart && leavesRoomForRace(action) ? holdWait(input.hold) : null
    return wait?.kind === 'wait' ? wait : null
  }

  /** Puts down a race that the loop could not take up before it paused. */
  loopPaused(loopId: string): void {
    this.deps.races.putDown(loopId, RACE_REASONS['loop-paused'])
  }

  /** Call it after every decision, before the agent plan is asked for a simpler step. */
  async afterDecision({ loop, input, action }: LoopRaceDecision): Promise<LoopRaceDirection> {
    const { races } = this.deps
    const open = races.openRace(loop.id)
    if (open && isRaceWaiting(open)) {
      const startsWork = action.kind === 'start-iteration' || action.kind === 'retry-crashed'
      return startsWork ? WAITS_FOR_ANSWER : PROCEED
    }
    const next = races.nextToRun(loop.id)
    const race =
      next ??
      (stallOf(action) !== null && this.isMeasuredStall(loop)
        ? await races.raceOnStall(loop.id)
        : null)
    if (!race) {
      return PROCEED
    }
    const prompt = resolveNextPrompt(input)
    if (leavesRoomForRace(action) && !('exhausted' in prompt)) {
      const paused = races.pausedFor(race.id)
      const before: RacePause | null = paused?.pauseReason
        ? {
            kind: 'pause',
            reason: paused.pauseReason,
            ...(paused.pauseDetail === null ? {} : { detail: paused.pauseDetail })
          }
        : null
      return {
        kind: 'race',
        race,
        source: prompt.promptSource,
        // with an agent plan the loop decides again, so the plan's steps follow a race that didn't help
        otherwise: before ?? (action.kind === 'pause' && !loop.config.agents ? action : null)
      }
    }
    if (action.kind === 'complete') {
      races.cancelIdle(loop.id, RACE_REASONS['loop-finished'])
      await races.recover(loop.id)
    } else if (action.kind === 'pause') {
      this.loopPaused(loop.id)
    }
    return PROCEED
  }

  /** Drives the race. If this throws, the race is settled already and the driver has failed. */
  async take(
    { race, source, otherwise }: Extract<LoopRaceDirection, { kind: 'race' }>,
    control: Omit<RaceControl, 'source'>
  ): Promise<LoopRaceTurnEnd> {
    const ended = await this.deps.races.run(race.id, { ...control, source })
    if (ended.state === 'applied') {
      return { kind: 'go-on', hasNewFiles: true }
    }
    // a stop, a pause or the app closing decides what comes next, whatever the race came to
    if (control.signal.aborted || control.isOver() || control.isPausing()) {
      return { kind: 'go-on', hasNewFiles: false }
    }
    if (isRaceWaiting(ended)) {
      return WAITS_FOR_ANSWER
    }
    // a person cancelled it, so the loop stays paused even if it ran before
    const isCancelled = ended.state === 'cancelled'
    return (
      otherwise ??
      (isCancelled ? { kind: 'pause', reason: 'user' } : { kind: 'go-on', hasNewFiles: false })
    )
  }

  /** A loop can also stall because nobody measured anything, and that proves nothing. */
  private isMeasuredStall(loop: StoredLoop): boolean {
    const last = this.deps.attempts.allocationAttempts(loop).slice(-LOOP_NO_PROGRESS_ITERATIONS)
    return last.length === LOOP_NO_PROGRESS_ITERATIONS && last.every(({ gain }) => gain === 'none')
  }
}
