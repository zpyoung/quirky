import { afterEach, describe, expect, it } from 'vitest'
import type { LoopRaceConfig } from '../../shared/fork-loops/loop-race-config'
import { LoopAttemptRecorder } from './loop-attempt-recording'
import { LoopAttemptStore } from './loop-attempt-store'
import { closeHarnessDatabases } from './loop-driver.test-support'
import { recordOf } from './loop-history.test-support'
import { createLoopRaceOperations } from './loop-race-operations'
import {
  connect,
  createRaceWorld,
  FILES,
  LOOP,
  onceAllWork,
  passing,
  removeCheckpointDirectories,
  scores,
  scoring,
  type WorkerScript
} from './loop-race.test-support'
import { PERSON, serve } from './loop-racing-service.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

const reachesGoal: WorkerScript = ({ write }) => write('goal.txt', 'yes\n')
const triesSomething: WorkerScript = ({ write }) => write('src/app.ts', 'something else\n')

const worldOf = (scripts: WorkerScript[], race: Partial<LoopRaceConfig> = {}) =>
  createRaceWorld({ files: FILES, scripts, race, config: { adaptive: scoring } })

describe('the record of a loop that raced', () => {
  it('shows what the race cost, and no way back to an earlier result', async () => {
    const h = serve(
      createRaceWorld({
        files: { ...FILES, 'goal.txt': 'no\n' },
        scripts: [triesSomething, reachesGoal],
        config: { adaptive: passing('goal.txt'), askBeforeNext: true }
      })
    )
    await h.workOnce()
    const before = recordOf(h)
    await h.ask()
    await h.until(() => h.row().state === 'completed')

    const record = recordOf(h)
    expect(record).toMatchObject({
      outcome: 'verified',
      iterations: 1,
      races: [
        {
          trigger: 'person',
          purpose: 'apply',
          state: 'applied',
          workers: 2,
          appliedBy: 'automatic',
          cost: { micros: 500_000 },
          activeMs: expect.any(Number)
        }
      ],
      restores: [],
      interventions: { resultChosen: null },
      omitted: { races: 0, restores: 0, checkpoints: 0 }
    })
    expect(record.checkpoints.every(({ attempt }) => attempt !== null)).toBe(true)
    expect(record.attempts.map(({ cost }) => cost)).toEqual(before.attempts.map(({ cost }) => cost))
  })

  it("counts a critic's look at the result, which says nothing about how the race worked", async () => {
    const h = connect(worldOf([scores(60), scores(80)]))
    await h.race()
    const worker = h.races.views(LOOP, 1)[0]?.workers[0]
    const critic = h.deps.meterFor?.({
      loopId: LOOP,
      reason: 'verify',
      verifies: worker?.opId ?? ''
    })
    const review = await critic?.run(
      { kind: 'reviewer', signalId: 'critic', timeoutMs: 1_000, agent: 'claude' },
      async ({ report }) => report({ costUsd: 0.25, quality: 'reported' })
    )
    expect(review?.ok).toBe(true)
    expect(recordOf(h).races).toMatchObject([{ cost: { micros: 750_000 } }])
    expect(h.races.views(LOOP, 1)[0]?.gain?.spentUsd).toBe(0.5)
  })

  it('says that a person picked the result, and starts no attempt from an earlier one', async () => {
    const world = worldOf([scores(60), scores(80)])
    const h = connect(world)
    world.scripts[1] = onceAllWork(world, (hands) => {
      h.steering.isPausing = true
      return scores(80)(hands)
    })
    const waiting = await h.race()
    h.steering.isPausing = false
    expect(recordOf(h).races).toMatchObject([{ state: 'needs-choice', appliedBy: null }])

    const { answerRace } = createLoopRaceOperations({
      service: { get: () => null },
      store: h.store,
      races: h.races,
      ownerDecisions: { assertMayResume: () => undefined },
      wake: async () => undefined,
      runtime: h.runtime
    })
    const checkpoint = waiting.selected ?? 0
    const { token, files } = await h.restores.preview(h.row(), checkpoint)
    const paths = files.map(({ path }) => path)
    await answerRace(
      {
        loopId: LOOP,
        raceId: waiting.id,
        revision: waiting.revision,
        answer: { kind: 'apply', checkpoint, token, paths }
      },
      PERSON
    )
    expect(recordOf(h)).toMatchObject({
      races: [{ state: 'applied', appliedBy: 'user' }],
      restores: []
    })

    const attempts = new LoopAttemptStore(h.database)
    const { store, ledger, checkpointStore: restores } = h
    const recorder = new LoopAttemptRecorder({ store, attempts, ledger, restores, now: Date.now })
    Object.assign(h.deps, h.evidence)
    // each worker of the race used up one
    const config = { ...h.row().config, caps: { maxIterations: 3 } }
    store.updateLoop(LOOP, { state: 'running', pauseReason: null, config })
    await h.run()
    const [iteration] = store.listIterations(LOOP)
    if (!iteration) {
      throw new Error('the loop did not work on')
    }
    recorder.recordEnding(h.row(), {
      iteration,
      activeMs: 0,
      externalWaitMs: 0
    })
    expect(attempts.list(LOOP, 1).attempts[0]?.input.restored).toBe(true)
    expect(recordOf(h).attempts).toMatchObject([{ n: 1, restored: false }])

    // going back to a result of the loop itself still counts
    const own = recordOf(h).checkpoints.at(-1)?.seq ?? 0
    h.checkpointStore.addRestore(LOOP, {
      checkpoint: own,
      trigger: 'user',
      state: 'applying',
      iteration: null,
      changes: [],
      reason: null,
      diff: null
    })
    expect(recordOf(h)).toMatchObject({
      restores: [{ checkpoint: own, state: 'applying' }],
      omitted: { restores: 0 }
    })
  })

  it('keeps an amount someone typed in for a worker out of what the race cost', async () => {
    const h = connect(worldOf([scores(60), scores(80)]))
    const { open } = h.sessions
    let opened = 0
    h.sessions.open = async (request) => {
      const session = await open(request)
      opened += 1
      return opened === 1 ? { ...session, readUsage: async () => null } : session
    }
    const race = await h.race()
    const isUnread = ({ opId }: { opId: string }): boolean =>
      h.ledger.read(h.row()).state.operations[opId]?.state === 'uncertain'
    const accepted = h.ledger.acceptUnmeasured(LOOP, {
      opId: h.workers(race.id).find(isUnread)?.opId ?? '',
      assumedMicros: 700_000,
      assumedActiveMs: null,
      by: 'desktop'
    })
    expect(accepted).toBe('accepted')
    const measured = { micros: 250_000, quality: 'partial' }
    expect(recordOf(h)).toMatchObject({
      total: { cost: measured, assumedMicros: 700_000 },
      races: [{ cost: measured }]
    })
  })

  it('names no model once a worker of another one was started', async () => {
    const other = { agent: 'codex', model: 'gpt-5.5-codex', effort: null, hint: null } as const
    const own = { agent: 'claude', model: 'opus', effort: null, hint: null } as const
    const raced = async (approaches: LoopRaceConfig['approaches']) => {
      const h = connect(worldOf([scores(60), scores(80)], { approaches }))
      h.database
        .connection()
        .prepare('UPDATE loops SET launch_overrides_json = ?')
        .run(JSON.stringify({ model: 'opus' }))
      await h.race()
      const { race: _race, ...config } = h.row().config
      // the settings may no longer say so
      h.store.updateLoop(LOOP, { config })
      return recordOf(h)
    }
    expect((await raced([own, own])).roles).toMatchObject({
      worker: { agent: 'claude', model: 'opus' },
      otherWorkers: false
    })
    expect((await raced([own, other])).roles).toMatchObject({
      worker: { agent: 'claude', model: null },
      otherWorkers: true
    })
  })
})
