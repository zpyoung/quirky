import { afterEach, describe, expect, it } from 'vitest'
import { LOW_VALUE_PAUSE } from '../../shared/fork-loops/loop-budget-allocation'
import { CRITIC_ROUNDS_USED } from '../../shared/fork-loops/loop-critic-hold'
import type { LoopAction } from '../../shared/fork-loops/loop-decision-rules'
import { readHistory } from './loop-decision-input'
import { closeHarnessDatabases } from './loop-driver.test-support'
import { buildRuntimeState } from './loop-iteration-evidence'
import { LoopRaceTurns } from './loop-race-turn'
import {
  connect,
  createRaceWorld,
  FILES,
  LOOP,
  removeCheckpointDirectories,
  scores,
  scoring
} from './loop-race.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

type Gain = 'gained' | 'none' | 'unmeasured'
const WORK = { kind: 'start-iteration', freshSession: false, promptSource: 'repeat' } as const
const STALLED = { kind: 'pause', reason: 'no-progress', detail: 'nothing got better' } as const

/** A loop at a boundary between two iterations, with real races behind it. */
function atBoundary(options: Partial<Parameters<typeof createRaceWorld>[0]> = {}) {
  const world = createRaceWorld({
    files: FILES,
    scripts: [scores(98), scores(120)],
    config: { adaptive: scoring },
    ...options
  })
  const host = connect(world)
  const state: { gains: Gain[]; recorded: string[] } = {
    gains: ['none', 'none', 'none'],
    recorded: []
  }
  const turns = new LoopRaceTurns({
    races: host.races,
    attempts: {
      allocationAttempts: () =>
        state.gains.map((gain) => ({
          activity: 'work' as const,
          gain,
          gainValue: null,
          approach: null,
          costMicros: null
        })),
      recordStep: (_loopId, step) => state.recorded.push(step)
    }
  })
  const decide = (action: LoopAction) => {
    const loop = host.row()
    const history = readHistory({ store: host.store }, LOOP)
    return turns.afterDecision({
      loop,
      action,
      input: {
        loop: loop.config,
        state: buildRuntimeState(loop, null, history),
        history,
        latest: null,
        now: 1,
        hold: {
          userPaused: false,
          stopRequested: null,
          awaitingApproval: false,
          connection: 'live',
          userTyping: false
        },
        queue: host.store.listQueue(LOOP)
      }
    })
  }
  const control = new AbortController()
  /** What the driver does with a decision, until it knows whether the loop goes on. */
  const carryOut = async (action: LoopAction) => {
    const direction = await decide(action)
    return direction.kind === 'race'
      ? turns.take(direction, {
          signal: control.signal,
          isPausing: () => host.steering.isPausing,
          isOver: () => host.steering.isOver
        })
      : direction
  }
  return { world, host, state, decide, carryOut }
}

describe('a race someone asked for', () => {
  it.each([
    { when: 'before the next iteration', action: WORK },
    {
      when: 'while the loop waits for its interval',
      action: { kind: 'wait', until: 9, reason: 'pacing' } as const
    },
    { when: 'when the loop has stalled', action: STALLED },
    {
      when: 'when the loop would ask before the next iteration',
      action: { kind: 'pause', reason: 'ask-before-next' } as const
    }
  ])('takes its turn $when', async ({ action }) => {
    const { host, decide } = atBoundary()
    const race = await host.start()
    expect(await decide(action)).toMatchObject({ kind: 'race', race: { id: race.id } })
  })

  it('waits until the last work is measured', async () => {
    const { host, decide } = atBoundary()
    await host.start()
    expect(await decide({ kind: 'observe', signals: ['metric'], reason: 'verify' })).toEqual({
      kind: 'proceed'
    })
    expect(host.races.openRace(LOOP)?.state).toBe('requested')
  })

  it.each([
    { how: 'finishes', action: { kind: 'complete' } as const, reason: 'finished before' },
    {
      how: 'pauses for something a person has to look at',
      action: { kind: 'pause', reason: 'protected-path', detail: 'src/secret.ts' } as const,
      reason: 'paused before'
    },
    {
      how: 'has critic findings nobody may review again',
      action: { kind: 'pause', reason: 'no-progress', detail: CRITIC_ROUNDS_USED } as const,
      reason: 'paused before'
    }
  ])('is over with that reason when the loop $how first', async ({ action, reason }) => {
    const { host, carryOut } = atBoundary()
    const race = await host.start()
    expect(await carryOut(action)).toEqual({ kind: 'proceed' })
    expect(host.raceStore.require(race.id)).toMatchObject({
      state: 'cancelled',
      reason: expect.stringContaining(reason)
    })
  })

  it('leaves a paused loop as it was when nothing beat its files, and a running one running', async () => {
    const paused = atBoundary()
    await paused.host.start({ paused: { pauseReason: 'cap-time', pauseDetail: null } })
    expect(await paused.carryOut(WORK)).toEqual({ kind: 'pause', reason: 'cap-time' })

    const running = atBoundary()
    await running.host.start()
    expect(await running.carryOut(WORK)).toEqual({ kind: 'go-on', hasNewFiles: false })
  })

  it('lets the loop go on with the files it applied, whatever it was paused for', async () => {
    const { host, carryOut, world } = atBoundary({ scripts: [scores(60), scores(80)] })
    await host.start({ paused: { pauseReason: 'no-progress', pauseDetail: null } })
    expect(await carryOut(WORK)).toEqual({ kind: 'go-on', hasNewFiles: true })
    expect(world.workspace.read('score.txt')).toBe('60\n')
  })

  it('pauses the loop when a person cancels it at work', async () => {
    const { world, host, state, carryOut } = atBoundary()
    const race = await host.start()
    world.scripts[0] = () => {
      void host.races.end(race.id, 0, 'cancelled')
      return 'hangs'
    }
    expect(await carryOut(WORK)).toEqual({ kind: 'pause', reason: 'user' })
    expect(state.recorded).toEqual([])
  })

  it('keeps the loop from working while its results wait for an answer', async () => {
    const { world, host, carryOut, decide } = atBoundary({ scripts: [scores(60), scores(80)] })
    await host.start()
    world.scripts[1] = (hands) => {
      host.steering.isPausing = true
      return scores(80)(hands)
    }
    expect(await carryOut(WORK)).toEqual({ kind: 'go-on', hasNewFiles: false })
    expect(host.races.openRace(LOOP)?.state).toBe('needs-choice')
    expect(await decide(WORK)).toEqual({ kind: 'pause', reason: 'ask-before-next' })
  })
})

describe('a stalled loop that may race', () => {
  const stalling = () => atBoundary({ race: { onStall: true } })

  it.each([STALLED, { kind: 'pause', ...LOW_VALUE_PAUSE } as const])(
    'races instead of pausing, and pauses for the same reason if that did not help',
    async (action) => {
      const { host, carryOut } = stalling()
      expect(await carryOut(action)).toEqual(action)
      expect(host.raceStore.list(LOOP)).toMatchObject([{ trigger: 'stall', state: 'kept' }])
      // the same files again would only cost more
      expect(await carryOut(action)).toEqual({ kind: 'proceed' })
    }
  )

  it.each<{ why: string; gains: Gain[] }>([
    { why: 'nobody measured an iteration', gains: ['none', 'unmeasured', 'none'] },
    { why: 'too little was measured', gains: ['none', 'none'] }
  ])('only pauses when $why', async ({ gains }) => {
    const { host, state, decide } = stalling()
    state.gains = gains
    expect(await decide(STALLED)).toEqual({ kind: 'proceed' })
    expect(host.raceStore.list(LOOP)).toEqual([])
  })

  it('races for no other pause', async () => {
    const { host, decide } = stalling()
    expect(await decide({ kind: 'pause', reason: 'cap-cost' })).toEqual({ kind: 'proceed' })
    expect(host.raceStore.list(LOOP)).toEqual([])
  })
})
