import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  asSavedData,
  type HandoffResourceFound,
  type HandoffResourceRef
} from '../../packages/plugin-sdk/handoff'
import { raceOf } from '../../shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopHandoffConfig } from '../../shared/fork-loops/loop-handoff'
import type { LoopRaceConfig } from '../../shared/fork-loops/loop-race-config'
import {
  raceRefusalText,
  type RaceRefusalCode
} from '../../shared/fork-loops/loop-race-eligibility'
import { sha256Of } from './loop-artifact-store'
import { closeHarnessDatabases } from './loop-driver.test-support'
import { assertRaceLetsEdit } from './loop-race-gates'
import {
  connect,
  createRaceWorld,
  FILES,
  LOOP,
  removeCheckpointDirectories,
  scores,
  scoring,
  type WorkerScript
} from './loop-race.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

const TEXT = 'Keep the limit at 40.\nMARKER-CONTENT'
const LABEL = 'MARKER-LABEL'
const copy = (id: string, required = true): HandoffResourceRef => ({
  provider: 'quirky.project-resources',
  id,
  revision: 'git:head:1',
  digest: sha256Of(TEXT),
  required
})
const FOUND: HandoffResourceFound = {
  audience: 'worker',
  collection: false,
  grant: 'active',
  digest: sha256Of(TEXT),
  text: TEXT,
  reference: null,
  problem: null,
  label: LABEL
}
const WITHDRAWN: HandoffResourceFound = { ...FOUND, digest: null, text: null, grant: 'withdrawn' }
const REQUIRED = copy('inp_required')
const OPTIONAL = copy('inp_optional', false)

function worldOf(
  handoff: Pick<LoopHandoffConfig, 'artifacts' | 'resources'>,
  scripts: WorkerScript[] = [scores(60), scores(80)],
  race: Partial<LoopRaceConfig> = {}
) {
  const world = createRaceWorld({
    files: { ...FILES, 'docs/plan.md': 'the plan\n' },
    scripts,
    race,
    config: { adaptive: scoring, handoff: { version: 1, policy: 'handoff', ...handoff } }
  })
  world.readCopy = async () => FOUND
  return world
}

const textOf = (code: RaceRefusalCode, number: number): string =>
  raceRefusalText({ code, detail: `${number}` })

/** Every byte the host stored, its database and saved files included. */
const storedIn = (directory: string): string =>
  readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'latin1'))
    .join('\n')

describe('what the workers of a race are given', () => {
  it("is the loop's exact copies and files, the same for each, and nothing of them is stored", async () => {
    const world = worldOf({
      artifacts: [{ path: 'docs/plan.md', digest: sha256Of('the plan\n') }, { path: 'gone.md' }],
      resources: [REQUIRED, OPTIONAL]
    })
    world.workspace.write('.quirky/loops/fix-tests-1/notes.md', 'MARKER-NOTES')
    const host = connect(world)
    const race = await host.race()

    expect(race.state).toBe('applied')
    expect(world.prompts).toHaveLength(2)
    expect(new Set(world.prompts.map(({ text }) => text)).size).toBe(1)
    const text = world.prompts[0]?.text ?? ''
    expect(text.split(asSavedData(TEXT))).toHaveLength(3)
    expect(text).toContain('docs/plan.md: open docs/plan.md')
    expect(text).not.toMatch(/gone\.md|MARKER-NOTES|LOOP_|worker|race|allowance/i)

    const stored = storedIn(world.profile)
    expect(stored).toContain(REQUIRED.id)
    expect(stored).not.toContain('MARKER')
    expect(JSON.stringify(host.races.views(LOOP, 1))).not.toMatch(/MARKER|inp_/)
  })

  it('leaves out an optional copy for all of them when the first one could not have it', async () => {
    const world = worldOf({ resources: [OPTIONAL, REQUIRED] })
    let asked = 0
    world.readCopy = async ({ id }) => {
      const isFirst = id === OPTIONAL.id && world.agents.length > 0 && (asked += 1) === 1
      return isFirst ? WITHDRAWN : FOUND
    }
    expect((await connect(world).race()).state).toBe('applied')
    expect(asked).toBe(2)
    expect(world.prompts.map(({ text }) => text.split(asSavedData(TEXT)).length)).toEqual([2, 2])
  })
})

describe('a race whose exact copy is withdrawn', () => {
  it.each<[RaceRefusalCode, HandoffResourceFound | null]>([
    ['copy-withdrawn', WITHDRAWN],
    ['copy-unconfirmed', null],
    ['copy-expired', { ...FOUND, digest: null, text: null, problem: 'expired' }]
  ])('is refused before anything is created, by number only: %s', async (code, answer) => {
    const world = worldOf({ resources: [OPTIONAL, REQUIRED] })
    world.readCopy = async () => answer
    const host = connect(world)
    await expect(host.start()).rejects.toThrow(textOf(code, 2))
    expect(textOf(code, 2)).not.toMatch(/inp_|MARKER/)
    expect(host.races.views(LOOP, 1)).toEqual([])
  })

  it.each([
    { when: 'while it waits for the loop', checks: 0 },
    { when: 'while its start is measured', checks: 2 }
  ])('fails $when, starts no agent and gives back what it held', async ({ checks }) => {
    const world = worldOf({ resources: [REQUIRED] })
    const host = connect(world)
    const { id } = await host.start()
    const withdraw = (): void => {
      world.readCopy = async () => WITHDRAWN
    }
    world.onCheck = withdraw
    if (checks === 0) {
      withdraw()
    }
    expect(await host.drive(id)).toMatchObject({
      state: 'failed',
      reason: textOf('copy-withdrawn', 1)
    })
    expect(world.checks).toHaveLength(checks)
    expect([world.agents, world.worktrees.size]).toEqual([[], 0])
    expect(host.races.views(LOOP, 1)[0]?.workers.map(({ cost }) => cost.heldUsd ?? 0)).toEqual(
      checks === 0 ? [] : [0, 0]
    )
  })

  it.each([
    { copyKind: 'required', named: REQUIRED },
    { copyKind: 'optional', named: OPTIONAL }
  ])(
    'leaves the choice to a person when only one worker got the $copyKind one',
    async ({ named }) => {
      const world = worldOf({ resources: [named] })
      const host = connect(world)
      const { id } = await host.start()
      let given = 0
      world.readCopy = async () => {
        const isAgentReady = world.agents.length > 0
        given += isAgentReady ? 1 : 0
        return given > 1 ? WITHDRAWN : FOUND
      }
      const race = await host.drive(id)

      expect(world.prompts).toHaveLength(1)
      const began = world.prompts[0]?.lane
      expect(race).toMatchObject({
        state: 'needs-choice',
        reason: textOf('copy-withdrawn', 1),
        selected: null
      })
      expect(world.workspace.read('score.txt')).toBe('100\n')
      expect(host.applied()).toEqual([])
      const [view] = host.races.views(LOOP, 1)
      const [refused] = view?.workers.filter(({ lane }) => lane !== began) ?? []
      expect(refused).toMatchObject({ state: 'failed', reason: textOf('copy-withdrawn', 1) })
      expect(refused?.cost.usd ?? 0).toBe(0)
      expect(refused?.cost.heldUsd ?? 0).toBe(0)
      expect(view?.alternatives).toHaveLength(1)
      expect(world.agents.some(({ isAlive }) => isAlive)).toBe(false)
      expect(world.worktrees.size).toBe(0)
    }
  )

  it('starts no later wave and calls no result of the first the best', async () => {
    const world = worldOf({ resources: [REQUIRED] }, [scores(60), scores(80), scores(10)], {
      waves: 3
    })
    const host = connect(world)
    world.scripts[0] = (hands) => {
      world.readCopy = async () => WITHDRAWN
      return scores(60)(hands)
    }
    expect(await host.race()).toMatchObject({ state: 'needs-choice', selected: null })
    expect(world.agents).toHaveLength(1)
  })
})

describe('a race that repeats another one', () => {
  const again = { purpose: 'compare', waves: 2 } as const

  it('does not use a copy of the first one that is no longer allowed', async () => {
    const world = worldOf({ resources: [OPTIONAL] })
    const host = connect(world)
    const { id: compareWith } = await host.race()
    world.readCopy = async () => WITHDRAWN
    await expect(host.start({ ...again, compareWith })).rejects.toThrow(textOf('copy-withdrawn', 1))
    world.readCopy = async () => FOUND
    host.store.updateLoop(LOOP, {
      config: { ...host.row().config, handoff: { version: 1, policy: 'handoff' } }
    })
    await expect(host.start({ ...again, compareWith })).rejects.toThrow(
      "loop's inputs have changed"
    )
  })

  it('says nothing about which way of working did better when it could not be finished', async () => {
    const world = worldOf({ resources: [REQUIRED] })
    const host = connect(world)
    const { id: compareWith } = await host.race()
    const { id } = await host.start({ ...again, compareWith })
    // both workers of the second race would keep the start, which must not count as its result
    world.scripts[0] = () => {
      world.readCopy = async () => WITHDRAWN
    }
    expect(await host.drive(id)).toMatchObject({
      state: 'compared',
      reason: textOf('copy-withdrawn', 1)
    })
    const [view] = host.races.views(LOOP, 1)
    expect(view?.modes).toMatchObject({ verdict: 'inconclusive' })
    expect(view?.modes).toMatchObject({ doubts: expect.arrayContaining(['no-result']) })
  })
})

it('keeps the copies of a loop as they are while its race is open', () => {
  const { config } = connect(worldOf({ resources: [REQUIRED] })).row()
  const without = { ...config, race: raceOf(2), handoff: undefined }
  const before = { ...without, handoff: config.handoff }
  expect(() => assertRaceLetsEdit({ state: 'running' }, before, without)).toThrow('Stop the race')
  expect(() => assertRaceLetsEdit({ state: 'applied' }, before, without)).not.toThrow()
})
