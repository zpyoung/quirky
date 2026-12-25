import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { AGENT_DID_NOT_STOP } from '../../shared/fork-loops/loop-agent-change-detail'
import type { LoopCaller } from './loop-caller'
import { LoopStoreError } from './loop-database'
import { closeHarnessDatabases } from './loop-driver.test-support'
import { assertRaceLetsEdit, assertRaceLetsResume } from './loop-race-gates'
import { createLoopRaceOperations } from './loop-race-operations'
import {
  connect,
  createRaceWorld,
  FILES,
  LOOP,
  onceAllWork,
  removeCheckpointDirectories,
  scores,
  scoring
} from './loop-race.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

const PERSON: LoopCaller = { kind: 'local-cli', paneKey: null, terminalHandle: null }
const inPane = (paneKey: string): LoopCaller => ({ ...PERSON, paneKey })

function serving(scripts = [scores(60), scores(80)]) {
  const world = createRaceWorld({ files: FILES, scripts, config: { adaptive: scoring } })
  const host = connect(world)
  const ownerDecisions = { assertMayResume: vi.fn((_loopId: string) => undefined) }
  /** The driver of a resumed loop, which takes the race at once. */
  const wake = vi.fn(async (_loopId: string, _caller: LoopCaller): Promise<void> => {
    const race = host.races.nextToRun(LOOP)
    if (race) {
      await host.drive(race.id)
    }
  })
  const operations = createLoopRaceOperations({
    service: { get: () => null },
    store: host.store,
    races: host.races,
    ownerDecisions,
    wake,
    runtime: host.runtime
  })
  const start = (caller = PERSON) =>
    operations.startRace(
      { loopId: LOOP, purpose: 'apply', expectedRevision: host.row().revisions },
      caller
    )
  const pauseFor = (pauseReason: 'user' | 'protected-path' | 'ask-before-next', detail?: string) =>
    host.store.updateLoop(LOOP, { state: 'paused', pauseReason, pauseDetail: detail ?? null })
  return { world, host, operations, ownerDecisions, wake, start, pauseFor }
}

/** A race that found two results while someone paused the loop, so a person has to answer. */
async function waiting() {
  const h = serving()
  h.world.scripts[1] = onceAllWork(h.world, (hands) => {
    h.host.steering.isPausing = true
    return scores(80)(hands)
  })
  const race = await h.start()
  h.host.steering.isPausing = false
  expect(race.state).toBe('needs-choice')
  const { token, files } = await h.host.restores.preview(h.host.row(), race.selected ?? 0)
  return {
    ...h,
    race,
    answer: (
      answer: Parameters<typeof h.operations.answerRace>[0]['answer'],
      caller = PERSON,
      raceId = race.id
    ) => h.operations.answerRace({ loopId: LOOP, raceId, revision: race.revision, answer }, caller),
    winner: {
      kind: 'apply' as const,
      checkpoint: race.selected ?? 0,
      token,
      paths: files.map(({ path }) => path)
    }
  }
}

describe('starting a race on a paused loop', () => {
  it('starts the loop as well, and answers with the race', async () => {
    const h = serving()
    h.pauseFor('user')
    expect(await h.start()).toMatchObject({ state: 'applied', trigger: 'person' })
    expect(h.wake).toHaveBeenCalledWith(LOOP, PERSON)
    expect((await h.operations.races(LOOP, undefined)).map(({ state }) => state)).toEqual([
      'applied'
    ])
  })

  it.each([
    {
      what: 'a question that is still open',
      prepare: (h: ReturnType<typeof serving>) =>
        h.ownerDecisions.assertMayResume.mockImplementation(() => {
          throw new LoopStoreError('loop_decision_required', 'Answer the question first')
        }),
      message: 'Answer the question first'
    },
    {
      what: 'a change to a protected path that nobody reviewed',
      prepare: (h: ReturnType<typeof serving>) => h.pauseFor('protected-path', 'src/secret.ts'),
      message: 'protected path'
    },
    {
      what: 'an old agent that may still run',
      prepare: (h: ReturnType<typeof serving>) => h.pauseFor('ask-before-next', AGENT_DID_NOT_STOP),
      message: 'may still be running'
    }
  ])('is no way round $what', async ({ prepare, message }) => {
    const h = serving()
    prepare(h)
    await expect(h.start()).rejects.toThrow(message)
    expect(h.host.raceStore.list(LOOP)).toEqual([])
    expect(h.wake).not.toHaveBeenCalled()
  })

  it('leaves no race behind when the loop can not be resumed', async () => {
    const h = serving()
    h.wake.mockRejectedValueOnce(new Error('the terminal is gone'))
    await expect(h.start()).rejects.toThrow('the terminal is gone')
    expect(h.host.races.openRace(LOOP)).toBeNull()
    expect((await h.start()).state).toBe('applied')
  })
})

describe("the loop's own agents", () => {
  it('can neither start a race nor answer one, race workers included', async () => {
    const h = await waiting()
    const [worker] = h.host.races.panesOf(LOOP)
    for (const pane of [h.host.row().paneKey, worker?.paneKey]) {
      const agent = inPane(pane ?? 'missing')
      await expect(h.start(agent)).rejects.toMatchObject({ code: 'loop_limit_refused' })
      for (const answer of [h.winner, { kind: 'keep-current' }, { kind: 'cancel' }] as const) {
        await expect(h.answer(answer, agent)).rejects.toMatchObject({ code: 'loop_limit_refused' })
      }
    }
    expect(h.host.races.openRace(LOOP)?.state).toBe('needs-choice')
    expect(h.world.workspace.read('score.txt')).toBe('100\n')
  })
})

describe('answering a race', () => {
  it('applies the result a person chose, but only while the loop does nothing', async () => {
    const h = await waiting()
    h.host.store.updateLoop(LOOP, { state: 'running' })
    await expect(h.answer(h.winner)).rejects.toThrow('Pause the loop first')
    expect(h.world.workspace.read('score.txt')).toBe('100\n')
    h.pauseFor('ask-before-next')
    expect((await h.answer(h.winner)).state).toBe('applied')
    expect(h.world.workspace.read('score.txt')).toBe('60\n')
    await expect(h.answer({ kind: 'cancel' })).rejects.toThrow('ended already')
  })

  it('keeps the files when a person wants none of the results', async () => {
    const h = await waiting()
    expect((await h.answer({ kind: 'keep-current' })).state).toBe('kept')
    expect(h.world.workspace.read('score.txt')).toBe('100\n')
  })

  it('knows no race of another loop', async () => {
    const h = await waiting()
    await expect(h.answer({ kind: 'cancel' }, PERSON, 'race-of-another-loop')).rejects.toThrow(
      'no such race'
    )
    expect(h.host.races.openRace(LOOP)?.state).toBe('needs-choice')
  })

  it('checks saved results, and keeps them for later when the loop can not be resumed', async () => {
    const h = serving()
    const race = await h.host.start()
    h.world.onCheck = () => {
      if (h.world.prompts.length === 2) {
        h.host.abort(false)
      }
    }
    const { revision, state } = await h.host.drive(race.id)
    expect(state).toBe('interrupted')
    h.world.onCheck = () => undefined
    const check = (seen: number) =>
      h.operations.answerRace(
        { loopId: LOOP, raceId: race.id, revision: seen, answer: { kind: 'check-saved' } },
        PERSON
      )
    h.wake.mockRejectedValueOnce(new Error('the terminal is gone'))
    await expect(check(revision)).rejects.toThrow('the terminal is gone')
    const again = h.host.raceStore.require(race.id)
    expect(again.state).toBe('interrupted')
    h.wake.mockResolvedValueOnce()
    await expect(check(again.revision)).resolves.toMatchObject({ state: 'checking' })
    expect(h.wake).toHaveBeenCalledTimes(2)
  })
})

describe('what an open race holds back', () => {
  it('a resume, until its question is answered', async () => {
    const h = await waiting()
    expect(() => assertRaceLetsResume(h.host.races.openRace(LOOP))).toThrow(
      expect.objectContaining({ code: 'loop_decision_required' })
    )
    await h.answer({ kind: 'keep-current' })
    expect(() => assertRaceLetsResume(h.host.races.openRace(LOOP))).not.toThrow()
    await h.host.start()
    expect(() => assertRaceLetsResume(h.host.races.openRace(LOOP))).not.toThrow()
  })

  it('an edit of what its results are judged by, and no other', async () => {
    const h = await waiting()
    const { config } = h.host.row()
    const edit = (patch: Partial<LoopConfig>) => () =>
      assertRaceLetsEdit(h.host.races.openRace(LOOP), config, { ...config, ...patch })
    expect(edit({ protectedPaths: ['src/**'] })).toThrow('Stop the race first')
    expect(edit({ race: undefined })).toThrow('Stop the race first')
    expect(edit({ adaptive: { ...scoring, constraints: [] } })).toThrow('Stop the race first')
    expect(edit({ caps: { maxIterations: 9 }, protectedPaths: [] })).not.toThrow()
    await h.answer({ kind: 'cancel' })
    expect(edit({ protectedPaths: ['src/**'] })).not.toThrow()
  })
})
