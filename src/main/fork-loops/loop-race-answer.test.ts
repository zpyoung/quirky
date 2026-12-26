import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import { LoopCheckpointControls } from './loop-checkpoint-controls'
import { assertNotOwnAgent } from './loop-limit-guard'
import { closeHarnessDatabases } from './loop-driver.test-support'
import {
  connect,
  createRaceWorld,
  FILES,
  LOOP,
  passing,
  removeCheckpointDirectories,
  scores,
  scoring,
  stateOf,
  type RaceHost
} from './loop-race.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

const twoScores = () =>
  createRaceWorld({
    files: FILES,
    scripts: [scores(60), scores(80)],
    config: { adaptive: scoring }
  })

async function previewOf(host: RaceHost, checkpoint: number | null) {
  const { token, files } = await host.restores.preview(host.row(), checkpoint ?? 0)
  return { checkpoint: checkpoint ?? 0, token, paths: files.map(({ path }) => path) }
}

describe('stopping and pausing a race', () => {
  it('drops a check that a stop interrupts, and leaves nothing behind', async () => {
    const world = twoScores()
    const before = stateOf(world)
    const host = connect(world)
    const race = await host.start()
    world.onCheck = () => {
      if (world.prompts.length === 2) {
        host.abort()
      }
    }
    expect(await host.drive(race.id)).toMatchObject({ state: 'cancelled' })
    expect(host.workers(race.id).map(({ measured }) => measured)).toEqual([null, null])
    expect(stateOf(world)).toEqual(before)
    expect([world.worktrees.size, world.agents.some(({ isAlive }) => isAlive)]).toEqual([0, false])
    expect(host.races.openRace(LOOP)).toBeNull()
  })

  it('stops agents at work and gives back what a later wave still held', async () => {
    const world = createRaceWorld({
      files: FILES,
      scripts: [() => 'hangs', scores(80)],
      config: { adaptive: scoring },
      race: { waves: 2 }
    })
    const host = connect(world, { limits: { maxCostUsd: 2 } })
    const race = await host.start()
    world.scripts[0] = () => {
      setTimeout(() => host.abort(), 20)
      return 'hangs'
    }
    expect(await host.drive(race.id)).toMatchObject({ state: 'cancelled' })
    expect(host.workers(race.id).map(({ state }) => state)).toEqual(['cancelled', 'cancelled'])
    expect(world.agents.map(({ isAlive }) => isAlive)).toEqual([false])
    expect(host.races.views(LOOP, 1)[0]?.workers.map(({ cost }) => cost)).toEqual([
      expect.objectContaining({ usd: 0.25, heldUsd: 0 }),
      expect.objectContaining({ usd: 0, heldUsd: 0 })
    ])
    // the money is free again, all but what the first worker used
    await expect(host.start({})).rejects.toThrow("doesn't cover every worker")
    expect(
      host.ledger.raceRefusal(host.row(), {
        raceId: 'next',
        race: { ...race.config, workerCostUsd: 0.8 }
      })
    ).toBeNull()
  })

  it('checks what is running when the loop pauses, but applies nothing', async () => {
    const world = twoScores()
    const host = connect(world)
    const race = await host.start()
    world.scripts[0] = (hands) => {
      host.steering.isPausing = true
      hands.write('score.txt', '60\n')
    }
    const paused = await host.drive(race.id)
    expect(paused).toMatchObject({
      state: 'needs-choice',
      selected: host.workers(race.id)[0]?.candidateSeq
    })
    expect(world.workspace.read('score.txt')).toBe('100\n')

    const applied = await host.races.apply(
      race.id,
      paused.revision,
      await previewOf(host, paused.selected)
    )
    expect(applied).toMatchObject({ state: 'applied', reason: null })
    expect(world.workspace.read('score.txt')).toBe('60\n')
    expect(host.applied()).toHaveLength(1)
  })
})

describe('files a person changes while a race runs', () => {
  it.each([
    { name: 'the file the winner changed', path: 'score.txt' },
    { name: 'another file', path: 'src/app.ts' }
  ])('applies nothing after an edit of $name', async ({ path }) => {
    const world = twoScores()
    const host = connect(world)
    const race = await host.start()
    world.onCheck = () => world.workspace.write(path, 'mine\n')
    const conflict = await host.drive(race.id)
    expect(conflict.state).toBe('conflict')
    expect(conflict.reason).toContain(path)
    expect(stateOf(world)).toMatchObject({
      ...(path === 'score.txt' ? {} : { 'score.txt': '100\n' }),
      [path]: 'mine\n'
    })
    expect(host.applied()).toEqual([])
  })

  it('applies the rest on request and never takes over the file that a person changed', async () => {
    const world = createRaceWorld({
      files: FILES,
      scripts: [scores(60, { 'src/app.ts': 'faster\n' }), scores(80)],
      config: { adaptive: scoring }
    })
    const host = connect(world)
    const race = await host.start()
    world.onCheck = () => world.workspace.write('src/app.ts', 'mine\n')
    const conflict = await host.drive(race.id)
    const choice = await previewOf(host, conflict.selected)
    expect(choice.paths).toEqual(['score.txt', 'src/app.ts'])
    const refused = await host.races.apply(race.id, conflict.revision, choice)
    expect(refused.state).toBe('conflict')
    expect(world.workspace.read('src/app.ts')).toBe('mine\n')

    const mixed = await host.races.apply(race.id, refused.revision, {
      ...(await previewOf(host, conflict.selected)),
      paths: ['score.txt']
    })
    expect(mixed).toMatchObject({
      state: 'applied',
      reason: expect.stringContaining('nobody has checked this mix')
    })
    expect(world.workspace.read('score.txt')).toBe('60\n')
    expect(world.workspace.read('src/app.ts')).toBe('mine\n')
  })

  it('writes nothing over an open editor with unsaved text', async () => {
    const world = twoScores()
    const host = connect(world, { askEditors: () => ['score.txt'] })
    expect(await host.race()).toMatchObject({ state: 'conflict' })
    expect(world.workspace.read('score.txt')).toBe('100\n')
  })

  it('puts everything back when a planned file changes during the write', async () => {
    const world = createRaceWorld({
      files: FILES,
      scripts: [scores(60, { 'src/app.ts': 'faster\n' }), scores(80)],
      config: { adaptive: scoring }
    })
    const host = connect(world, {
      askEditors: () => world.workspace.write('src/app.ts', 'mine\n')
    })
    expect(await host.race()).toMatchObject({ state: 'conflict' })
    expect(world.workspace.read('score.txt')).toBe('100\n')
    expect(world.workspace.read('src/app.ts')).toBe('mine\n')
  })

  it('says that a mix is unchecked when an unrelated file changes during the write', async () => {
    const world = twoScores()
    const host = connect(world, {
      askEditors: () => world.workspace.write('src/app.ts', 'mine\n')
    })
    expect(await host.race()).toMatchObject({
      state: 'applied',
      reason: expect.stringContaining('nobody has checked this mix')
    })
    expect(world.workspace.read('score.txt')).toBe('60\n')
    expect(world.workspace.read('src/app.ts')).toBe('mine\n')
  })

  it('waits instead of writing while someone is at work there', async () => {
    const world = twoScores()
    const host = connect(world)
    host.working.push({ paneKey: 'claude (tab-9)' })
    const race = await host.race()
    expect(race).toMatchObject({
      state: 'needs-choice',
      reason: expect.stringContaining('claude (tab-9)')
    })
    expect(world.workspace.read('score.txt')).toBe('100\n')
  })
})

describe('answering a race', () => {
  const tradeoff = async () => {
    const world = createRaceWorld({
      files: { 'a.txt': 'yes\n', 'b.txt': 'no\n', 'c.txt': 'no\n' },
      scripts: [
        ({ write }) => {
          write('a.txt', 'no\n')
          write('b.txt', 'yes\n')
        },
        ({ write }) => {
          write('a.txt', 'no\n')
          write('c.txt', 'yes\n')
        },
        ({ write }) => {
          write('a.txt', 'no\n')
        }
      ],
      config: { adaptive: passing('a.txt', 'b.txt', 'c.txt') }
    })
    const host = connect(world)
    return { world, host, race: await host.race() }
  }

  it('applies one of the results it offers, once, and no other', async () => {
    const { world, host, race } = await tradeoff()
    expect(race.state).toBe('needs-choice')
    const [first, second, third] = host.workers(race.id)
    await expect(
      host.races.apply(race.id, race.revision, await previewOf(host, third?.candidateSeq ?? 0))
    ).rejects.toThrow('no such result')
    const choice = await previewOf(host, second?.candidateSeq ?? 0)
    await expect(host.races.apply(race.id, race.revision - 1, choice)).rejects.toThrow('changed')

    const both = await Promise.allSettled([
      host.races.apply(race.id, race.revision, choice),
      host.races.apply(race.id, race.revision, choice)
    ])
    expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(world.workspace.read('c.txt')).toBe('yes\n')
    expect(host.applied()).toHaveLength(1)
    await expect(
      host.races.apply(race.id, host.raceStore.require(race.id).revision, choice)
    ).rejects.toThrow('changed')
    // the other results can still be copied out, also the one it never offered
    const other = await host.restores.export(host.row(), first?.candidateSeq ?? 0)
    expect(readFileSync(join(other.path, 'b.txt'), 'utf8')).toBe('yes\n')
    const unoffered = await host.restores.export(host.row(), third?.candidateSeq ?? 0)
    expect(readFileSync(join(unoffered.path, 'a.txt'), 'utf8')).toBe('no\n')
  })

  it('still offers its first pick after another result could not be applied', async () => {
    const seconds = { command: 'cat time.txt', timeoutSeconds: 60, unit: 's', confirmReadings: 1 }
    const ordered: AdaptiveLoopConfig = {
      ...scoring,
      objective: {
        kind: 'improve',
        metric: { command: 'cat score.txt', timeoutSeconds: 60, unit: 'ms', confirmReadings: 1 },
        direction: 'decrease',
        minimumChange: 5,
        tradeoffs: {
          metrics: [{ ...seconds, id: 'time', direction: 'decrease', minimumChange: 5 }],
          order: ['metric', 'time']
        }
      }
    }
    const world = createRaceWorld({
      files: { ...FILES, 'time.txt': '100\n' },
      scripts: [scores(50, { 'time.txt': '90\n' }), scores(70, { 'time.txt': '40\n' })],
      config: { adaptive: ordered }
    })
    const host = connect(world)
    const race = await host.start()
    world.onCheck = () => {
      host.steering.isPausing = world.prompts.length === 2
    }
    const waiting = await host.drive(race.id)
    const [pick, other] = host.workers(race.id).map(({ candidateSeq }) => candidateSeq)
    expect(waiting).toMatchObject({ state: 'needs-choice', selected: pick })
    expect(host.races.views(LOOP, 1)[0]).toMatchObject({ selected: pick, alternatives: [other] })

    const { restore } = host.restores
    host.restores.restore = async () => {
      throw new Error('the disk is full')
    }
    await expect(
      host.races.apply(race.id, waiting.revision, await previewOf(host, other ?? 0))
    ).rejects.toThrow('the disk is full')
    host.restores.restore = restore.bind(host.restores)
    const [failed] = host.races.views(LOOP, 1)
    expect(failed).toMatchObject({
      state: 'needs-choice',
      reason: 'Nothing was applied: the disk is full',
      selected: other,
      alternatives: [pick]
    })

    await host.races.apply(race.id, failed?.revision ?? 0, await previewOf(host, pick ?? 0))
    expect(world.workspace.read('score.txt')).toBe('50\n')
    expect(host.applied()).toHaveLength(1)
  })

  it('shows nothing as applied once the files were kept, and still lets the pick be copied out', async () => {
    const world = twoScores()
    const host = connect(world)
    const race = await host.start()
    world.onCheck = () => {
      host.steering.isPausing = world.prompts.length === 2
    }
    const waiting = await host.drive(race.id)
    await host.races.end(race.id, waiting.revision, 'kept')
    const [view] = host.races.views(LOOP, 1)
    expect(view).toMatchObject({ state: 'kept', selected: null, alternatives: [waiting.selected] })
    const { path } = await host.restores.export(host.row(), waiting.selected ?? 0)
    expect(readFileSync(join(path, 'score.txt'), 'utf8')).toBe('60\n')
  })

  it('keeps the files as they are and lets another race start', async () => {
    const { world, host, race } = await tradeoff()
    await expect(host.start()).rejects.toThrow("last race isn't finished")
    const kept = await host.races.end(race.id, race.revision, 'kept')
    expect(kept.state).toBe('kept')
    expect(world.workspace.read('a.txt')).toBe('yes\n')
    await expect(host.start()).resolves.toMatchObject({ state: 'requested' })
  })

  it("lets no worker's agent answer for the person", async () => {
    const { host, race } = await tradeoff()
    const ran = host.workers(race.id)[1]?.ran
    const caller = {
      kind: 'local-cli',
      paneKey: ran?.paneKey ?? null,
      terminalHandle: null
    } as const
    const raceWorkers = host.races.panesOf(LOOP)
    expect(() =>
      assertNotOwnAgent({
        loop: host.row(),
        caller,
        raceWorkers,
        runtime: host.runtime
      })
    ).toThrow("own agent can't")
    const controls = new LoopCheckpointControls({
      loops: host.store,
      recording: host.recording,
      runtime: host.runtime,
      isDriving: () => false,
      publish: () => undefined,
      raceWorkers: () => raceWorkers
    })
    await expect(controls.keepCurrent(LOOP, caller)).rejects.toThrow("own agent can't")
    await expect(controls.choose(LOOP, null, caller)).rejects.toThrow("own agent can't")
  })

  it('hides race results from the ordinary checkpoints of a loop', async () => {
    const { host, race } = await tradeoff()
    const listed = await host.recording.checkpoints.list(host.row())
    expect(race.start).not.toBeNull()
    expect(listed.checkpoints).toEqual([])
  })
})
