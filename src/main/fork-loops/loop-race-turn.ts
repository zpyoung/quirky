import {
  holdWait,
  resolveNextPrompt,
  type DecideNextInput,
  type LoopAction
} from '../../shared/fork-loops/loop-decision-rules'
import { LOOP_NO_PROGRESS_ITERATIONS, type PauseReason } from '../../shared/fork-loops/loop-types'
import { isRaceWaiting, type RaceState } from '../../shared/fork-loops/loop-race'
import { RACE_REASONS } from '../../shared/fork-loops/loop-race-reasons'
import { stallOf } from './loop-agent-director'
import type { LoopAttemptRecorder } from './loop-attempt-recording'
import type { StoredLoop } from './loop-database'
import type { StoredRace } from './loop-race-records'
import type { RaceControl } from './loop-race-runner'
import type { RaceSource } from './loop-race-start'
import type { LoopRaces, RacePausedFor } from './loop-races'

type LoopRaceDecision = { loop: StoredLoop; input: DecideNextInput; action: LoopAction }

export type LoopRaceHold = Extract<LoopAction, { kind: 'wait' | 'pause' }>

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

/** Races that got as far as comparing what their workers made. */
const COMPARED_RESULTS: ReadonlySet<RaceState> = new Set([
  'applied',
  'kept',
  'compared',
  'needs-choice',
  'conflict'
])

const PROCEED = { kind: 'proceed' } as const
const ASKS_BEFORE_NEXT = { kind: 'pause', reason: 'ask-before-next' } as const

function pauseOf(paused: RacePausedFor | null): RacePause | null {
  return paused?.pauseReason
    ? {
        kind: 'pause',
        reason: paused.pauseReason,
        ...(paused.pauseDetail === null ? {} : { detail: paused.pauseDetail })
      }
    : null
}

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
  /** Loops whose last turn was a race that changed their files. */
  private readonly hasNewFiles = new Set<string>()

  constructor(
    private readonly deps: {
      races: Pick<
        LoopRaces,
        | 'openRace'
        | 'nextToRun'
        | 'pausedFor'
        | 'takenBackFrom'
        | 'raceOnStall'
        | 'mayRaceOnStall'
        | 'run'
        | 'putDown'
        | 'cancelIdle'
        | 'recover'
      >
      attempts: Pick<LoopAttemptRecorder, 'allocationAttempts' | 'recordStep'>
    }
  ) {}

  /** Whether races can have a say in what this loop does next. */
  concerns({ id, config }: StoredLoop): boolean {
    const { races } = this.deps
    return (
      config.race !== undefined ||
      races.openRace(id) !== null ||
      races.takenBackFrom(id) !== null ||
      this.hasNewFiles.has(id)
    )
  }

  /**
   * What keeps the next turn from starting. A race was the turn a person had agreed to, so a loop that
   * asks before each one asks again after it. And a due race waits while someone uses the loop's
   * terminal, as an iteration would: files they change meanwhile keep its result from being applied.
   */
  holdBefore({ loop, input, action }: LoopRaceDecision): LoopRaceHold | null {
    const { races } = this.deps
    if (
      action.kind === 'start-iteration' &&
      loop.config.askBeforeNext &&
      this.hasNewFiles.has(loop.id)
    ) {
      return ASKS_BEFORE_NEXT
    }
    const mayStart =
      races.nextToRun(loop.id) !== null ||
      (stallOf(action) !== null && races.mayRaceOnStall(loop.id) && this.isMeasuredStall(loop))
    const wait = mayStart && leavesRoomForRace(action) ? holdWait(input.hold) : null
    return wait?.kind === 'wait' ? wait : null
  }

  /**
   * The pause a loop goes back to when a person takes back a race that hadn't started yet. The loop
   * only ran for that race, so nothing else may follow, least of all a paid iteration.
   */
  pauseAfterTakingBack(loopId: string): RacePause | null {
    return pauseOf(this.deps.races.takenBackFrom(loopId))
  }

  /** Puts down a race that the loop could not take up before it paused. */
  loopPaused(loopId: string): void {
    this.hasNewFiles.delete(loopId)
    this.deps.races.putDown(loopId, RACE_REASONS['loop-paused'])
  }

  /** Call it after every decision, before the agent plan is asked for a simpler step. */
  async afterDecision({ loop, input, action }: LoopRaceDecision): Promise<LoopRaceDirection> {
    const { races } = this.deps
    const open = races.openRace(loop.id)
    if (open && isRaceWaiting(open)) {
      const startsWork = action.kind === 'start-iteration' || action.kind === 'retry-crashed'
      return startsWork ? ASKS_BEFORE_NEXT : PROCEED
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
      const before = pauseOf(races.pausedFor(race.id))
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
    if (COMPARED_RESULTS.has(ended.state)) {
      this.deps.attempts.recordStep(race.loopId, 'raced')
    }
    if (ended.state === 'applied') {
      this.hasNewFiles.add(race.loopId)
      return { kind: 'go-on', hasNewFiles: true }
    }
    // a stop, a pause or the app closing decides what comes next, whatever the race came to
    if (control.signal.aborted || control.isOver() || control.isPausing()) {
      return { kind: 'go-on', hasNewFiles: false }
    }
    if (isRaceWaiting(ended)) {
      return ASKS_BEFORE_NEXT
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
