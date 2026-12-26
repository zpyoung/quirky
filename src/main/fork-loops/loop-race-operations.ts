import type { LoopRaceView } from '../../shared/fork-loops/loop-race'
import { LOOP_RACE_REPORT_LIMIT } from '../../shared/fork-loops/loop-race-api'
import { RACE_NEEDS_ADAPTIVE } from '../../shared/fork-loops/loop-race-config'
import { RACE_REASONS } from '../../shared/fork-loops/loop-race-reasons'
import type { AdaptiveLoopOperations } from './adaptive-loop-operations'
import { requireAdaptiveLoop, type AdaptiveLoopSource } from './adaptive-loop-lookup'
import type { LoopCaller } from './loop-caller'
import { LoopStoreError, type StoredLoop } from './loop-database'
import type { LoopDriverRuntime } from './loop-driver-types'
import { assertNotOwnAgent } from './loop-limit-guard'
import type { LoopOwnerDecisions } from './loop-owner-decisions'
import { assertIdleForAnswer, assertPauseLetsRace } from './loop-race-gates'
import type { LoopRaces, RacePausedFor } from './loop-races'

/** Racing approaches for a loop, and answering a race that waits for a person. */
export function createLoopRaceOperations(
  deps: AdaptiveLoopSource & {
    races: Pick<
      LoopRaces,
      'request' | 'views' | 'apply' | 'end' | 'checkSaved' | 'openRace' | 'panesOf' | 'putDown'
    >
    ownerDecisions: Pick<LoopOwnerDecisions, 'assertMayResume'>
    /** Resumes a loop that is paused; one that runs takes the race at its next boundary. */
    wake(loopId: string, caller: LoopCaller): Promise<unknown>
    runtime: LoopDriverRuntime
  }
): Pick<AdaptiveLoopOperations, 'races' | 'startRace' | 'answerRace'> {
  const { races, ownerDecisions, runtime } = deps
  const adaptiveLoop = (loopId: string): StoredLoop =>
    requireAdaptiveLoop(deps, loopId, RACE_NEEDS_ADAPTIVE)
  const viewOf = (loopId: string, raceId: string): LoopRaceView => {
    const view = races.views(loopId, LOOP_RACE_REPORT_LIMIT).find(({ id }) => id === raceId)
    if (!view) {
      throw new LoopStoreError('loop_invalid_transition', 'This loop has no such race')
    }
    return view
  }
  /** Everything a resume would refuse, before anything is stored for the race. */
  const assertMayStart = (loop: StoredLoop): void => {
    if (loop.state === 'paused') {
      ownerDecisions.assertMayResume(loop.id)
      assertPauseLetsRace(loop)
    }
  }
  const pausedNow = ({ state, pauseReason, pauseDetail }: StoredLoop): RacePausedFor | undefined =>
    state === 'paused' ? { pauseReason, pauseDetail } : undefined
  const forPerson = (loopId: string, caller: LoopCaller): StoredLoop => {
    const loop = adaptiveLoop(loopId)
    assertNotOwnAgent({ loop, caller, raceWorkers: races.panesOf(loopId), runtime })
    return loop
  }
  const wake = async (loopId: string, caller: LoopCaller): Promise<void> => {
    try {
      await deps.wake(loopId, caller)
    } catch (error) {
      races.putDown(loopId, RACE_REASONS['not-resumed'])
      throw error
    }
  }
  return {
    races: async (loopId, limit = LOOP_RACE_REPORT_LIMIT) => {
      adaptiveLoop(loopId)
      return races.views(loopId, limit)
    },

    startRace: async ({ loopId, purpose, compareWith, waves, expectedRevision }, caller) => {
      const loop = forPerson(loopId, caller)
      assertMayStart(loop)
      const paused = pausedNow(loop)
      const race = await races.request(loopId, {
        purpose,
        trigger: 'person',
        compareWith: compareWith ?? null,
        seen: expectedRevision,
        ...(waves === undefined ? {} : { waves }),
        ...(paused ? { paused } : {})
      })
      await wake(loopId, caller)
      return viewOf(loopId, race.id)
    },

    answerRace: async ({ loopId, raceId, revision, answer }, caller) => {
      const loop = forPerson(loopId, caller)
      // first, because a race of another loop has not ended just because this one can't answer it
      viewOf(loopId, raceId)
      if (races.openRace(loopId)?.id !== raceId) {
        throw new LoopStoreError(
          'loop_invalid_transition',
          'This race has ended already. Showing its result.'
        )
      }
      switch (answer.kind) {
        case 'apply': {
          assertIdleForAnswer(loop)
          const { checkpoint, token, paths } = answer
          await races.apply(raceId, revision, { checkpoint, token, paths })
          break
        }
        case 'keep-current':
          await races.end(raceId, revision, 'kept')
          break
        case 'cancel':
          await races.end(raceId, revision, 'cancelled')
          break
        case 'check-saved':
          assertIdleForAnswer(loop)
          assertMayStart(loop)
          races.checkSaved(raceId, revision, pausedNow(loop))
          await wake(loopId, caller)
          break
      }
      return viewOf(loopId, raceId)
    }
  }
}
