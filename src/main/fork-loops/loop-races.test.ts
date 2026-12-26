import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeHarnessDatabases } from './loop-driver.test-support'
import {
  connect,
  createRaceWorld,
  FILES,
  LOOP,
  removeCheckpointDirectories,
  scores,
  scoring,
  type RaceWorld
} from './loop-race.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

const worldOf = (options: Partial<Parameters<typeof createRaceWorld>[0]> = {}): RaceWorld =>
  createRaceWorld({
    files: FILES,
    scripts: [scores(98), scores(120)],
    config: { adaptive: scoring },
    ...options
  })

describe('asking for a race', () => {
  it('starts one race, however often the same request arrives', async () => {
    const host = connect(worldOf())
    const { revisions: seen } = host.row()
    const race = await host.start({ seen })
    await host.races.end(race.id, race.revision, 'cancelled')
    await expect(host.start({ seen })).rejects.toThrow('changed since you looked')
    expect(host.raceStore.list(LOOP)).toHaveLength(1)
    await expect(host.start({ seen: host.row().revisions })).resolves.toBeDefined()
  })

  it('starts none for a loop that was stopped or edited while the host looked at it', async () => {
    const host = connect(worldOf())
    const { refusal } = host.sessions
    const during = (change: Parameters<typeof host.store.updateLoop>[1]): void => {
      host.sessions.refusal = async () => {
        host.sessions.refusal = refusal
        host.store.updateLoop(LOOP, change)
        return null
      }
    }
    during({ config: { ...host.row().config, protectedPaths: ['src/**'] } })
    await expect(host.start()).rejects.toThrow('changed since you looked')
    during({ state: 'stopped' })
    await expect(host.start()).rejects.toThrow('has ended')
    expect(host.raceStore.list(LOOP)).toEqual([])
  })

  it('refuses a folder without a repository by its own reason', async () => {
    const world = worldOf()
    world.isFolder = true
    await expect(connect(world).start()).rejects.toThrow('in a folder workspace')
  })

  it('refuses a folder workspace whose folder is a repository, and leaves its loop to pause', async () => {
    const world = worldOf({ race: { onStall: true } })
    world.setupPolicy = null
    const host = connect(world)
    expect(await host.races.raceOnStall(LOOP)).toBeNull()
    await expect(host.start()).rejects.toThrow('in a folder workspace')
  })

  it('names the limit that a loop reached before its race could start', async () => {
    const host = connect(worldOf())
    const race = await host.start()
    host.store.updateLoop(LOOP, { config: { ...host.row().config, caps: { maxIterations: 1 } } })
    expect(await host.drive(race.id)).toMatchObject({
      state: 'failed',
      reason: expect.stringContaining('fewer iterations left')
    })
  })
})

describe('a race that waits for the next boundary of its loop', () => {
  it('survives a resume, and ends with the reason of a loop that pauses first', async () => {
    const host = connect(worldOf())
    const race = await host.start()
    await host.races.recover(LOOP)
    expect(host.races.openRace(LOOP)?.state).toBe('requested')

    expect(host.races.cancelIdle(LOOP, 'The loop paused first.')).toBe(true)
    expect(host.raceStore.require(race.id)).toMatchObject({
      state: 'cancelled',
      reason: 'The loop paused first.'
    })
    const next = await host.start()
    expect((await host.drive(next.id)).state).toBe('kept')
  })

  it('is not cancelled from outside once it runs', async () => {
    const world = worldOf()
    const host = connect(world)
    const race = await host.start()
    let isCancelled: boolean | null = null
    world.onCheck = () => {
      isCancelled ??= host.races.cancelIdle(LOOP)
    }
    expect((await host.drive(race.id)).state).toBe('kept')
    expect(isCancelled).toBe(false)
  })
})

describe('what an earlier process left behind', () => {
  const abandoned = async () => {
    const world = worldOf()
    const dead = connect(world)
    const race = await dead.start()
    world.scripts[0] = () => {
      dead.database.isDead = true
    }
    await dead.drive(race.id).catch(() => undefined)
    expect(world.agents.some(({ isAlive }) => isAlive)).toBe(true)
    return world
  }

  it('is cleaned up before anyone who asks for that may go on', async () => {
    const world = await abandoned()
    const host = connect(world)
    const { closeIn } = host.sessions
    host.sessions.closeIn = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      return closeIn(...args)
    }
    const first = host.races.recover(LOOP)
    await host.races.recover(LOOP)
    expect(world.agents.some(({ isAlive }) => isAlive)).toBe(false)
    expect(host.races.openRace(LOOP)?.state).toBe('interrupted')
    await first
  })

  it('leaves no question open on a loop that has ended', async () => {
    const world = await abandoned()
    const host = connect(world)
    host.store.updateLoop(LOOP, { state: 'stopped' })
    await host.races.recover(LOOP)
    expect(host.races.views(LOOP, 1)[0]).toMatchObject({
      state: 'cancelled',
      reason: expect.stringContaining('loop ended')
    })
    expect(world.agents.some(({ isAlive }) => isAlive)).toBe(false)
  })
})

describe('a race that a measured stall starts', () => {
  it('needs permission, room for another race, and files that have not failed before', async () => {
    const unasked = connect(worldOf())
    expect(await unasked.races.raceOnStall(LOOP)).toBeNull()

    const world = worldOf({ race: { onStall: true, maxRaces: 2 } })
    const host = connect(world)
    const race = await host.races.raceOnStall(LOOP)
    expect(race).toMatchObject({ trigger: 'stall', purpose: 'apply' })
    expect((await host.drive(race?.id ?? '')).state).toBe('kept')
    expect(await host.races.raceOnStall(LOOP)).toBeNull()

    world.workspace.write('src/app.ts', 'another idea\n')
    const second = await host.races.raceOnStall(LOOP)
    expect((await host.drive(second?.id ?? '')).state).toBe('kept')
    world.workspace.write('src/app.ts', 'a third one\n')
    expect(await host.races.raceOnStall(LOOP)).toBeNull()
  })

  it('leaves the loop to its ordinary pause when it can not race', async () => {
    const world = worldOf({ race: { onStall: true } })
    world.setupPolicy = 'ask'
    expect(await connect(world).races.raceOnStall(LOOP)).toBeNull()
  })
})

describe('what every client sees of the latest race', () => {
  it('counts the agents that run, and names the workers before there are any', async () => {
    const world = worldOf()
    const host = connect(world)
    expect(host.races.summary(LOOP)).toBeUndefined()
    const race = await host.start()
    expect(host.races.summary(LOOP)).toMatchObject({
      state: 'requested',
      workers: { total: 2, working: 0 }
    })
    let seen: Promise<void> | undefined
    const untilBothWork = (): Promise<void> =>
      (seen ??= vi.waitFor(() => expect(host.races.summary(LOOP)?.workers.working).toBe(2), 5000))
    world.scripts[0] = world.scripts[1] = untilBothWork
    await host.drive(race.id)
    expect(host.races.summary(LOOP)).toMatchObject({
      id: race.id,
      state: 'kept',
      workers: { total: 2, working: 0 }
    })
  })

  it('still counts a worker whose agent nobody saw end', async () => {
    const world = worldOf()
    world.unseenLanes.add(1)
    const host = connect(world)
    const race = await host.race()
    expect(host.workers(race.id).map(({ state }) => state)).toContain('unknown-end')
    expect(host.races.summary(LOOP)?.workers).toEqual({ total: 2, working: 1 })
  })

  it('ends such an agent later, once the host can, and keeps its worktree', async () => {
    const world = worldOf()
    world.unseenLanes.add(1)
    const race = await connect(world).race()
    expect(race.state).toBe('kept')
    expect(world.agents.filter(({ isAlive }) => isAlive)).toMatchObject([{ lane: 1 }])

    const host = connect(world)
    await host.races.recover(LOOP)
    expect(host.workers(race.id)[0]?.state).toBe('unknown-end')
    world.unseenLanes.clear()
    await host.races.recover(LOOP)
    expect(world.agents.some(({ isAlive }) => isAlive)).toBe(false)
    expect(host.races.summary(LOOP)?.workers.working).toBe(0)
    expect(host.races.worker(host.workers(race.id)[0]?.opId ?? '')?.isOver).toBe(true)
    expect(host.races.views(LOOP, 1)[0]?.retained).toHaveLength(1)
    expect(host.raceStore.require(race.id).state).toBe('kept')
  })
})

describe('cancelling a race at work', () => {
  it('stops its agents first and leaves the files of the loop alone', async () => {
    const world = worldOf({ scripts: [() => 'hangs', scores(60)] })
    const host = connect(world)
    const race = await host.start()
    let answered: Promise<unknown> = Promise.resolve()
    world.scripts[0] = () => {
      answered = host.races.end(race.id, race.revision, 'cancelled').then(({ state }) => ({
        state,
        isAnyAlive: world.agents.some(({ isAlive }) => isAlive),
        worktrees: world.worktrees.size
      }))
      return 'hangs'
    }
    expect((await host.drive(race.id)).state).toBe('cancelled')
    expect(await answered).toEqual({ state: 'cancelled', isAnyAlive: false, worktrees: 0 })
    expect(world.workspace.read('score.txt')).toBe('100\n')
  })
})

it('charges checks of an applied result to its worker until the loop works again', async () => {
  const host = connect(worldOf({ scripts: [scores(80), scores(60)] }))
  expect(host.races.verifies(LOOP)).toBeUndefined()
  const race = await host.race()
  expect(race.state).toBe('applied')
  expect(host.races.verifies(LOOP)).toBe(host.workers(race.id)[1]?.opId)
  host.store.insertIteration(LOOP, {
    n: 1,
    attempt: 0,
    promptSent: 'go',
    startedAt: Date.now() + 1000
  })
  expect(host.races.verifies(LOOP)).toBeUndefined()
})

describe('repeating a race with another order of work', () => {
  it('tells which order did better, and never applies a result of it', async () => {
    const world = worldOf({ scripts: [scores(60), scores(80)] })
    const host = connect(world)
    const first = await host.race()
    const again = { compareWith: first.id, waves: 2 }
    await expect(host.start(again)).rejects.toThrow("can't be applied")
    for (const waves of [1, 3, undefined]) {
      await expect(host.start({ ...again, waves, purpose: 'compare' })).rejects.toThrow('waves')
    }

    world.scripts[0] = scores(70)
    const { id } = await host.start({ ...again, purpose: 'compare' })
    expect(host.races.views(LOOP, 1)[0]?.modes).toBeNull()
    expect(await host.drive(id)).toMatchObject({
      state: 'compared',
      start: { checkpoint: first.start?.checkpoint }
    })
    expect(host.races.views(LOOP, 1)[0]?.modes).toEqual({
      verdict: 'race-better',
      metrics: ['metric']
    })
    expect(host.applied()).toHaveLength(1)
    expect(world.workspace.read('score.txt')).toBe('60\n')
  })

  it('says so when working one after another did better, and still applies nothing', async () => {
    const world = worldOf({ scripts: [scores(80), scores(90)] })
    const host = connect(world)
    const first = await host.race()
    world.scripts[1] = scores(50)
    const { id } = await host.start({ compareWith: first.id, waves: 2, purpose: 'compare' })
    expect((await host.drive(id)).state).toBe('compared')
    expect(host.races.views(LOOP, 1)[0]?.modes).toEqual({
      verdict: 'sequential-better',
      metrics: ['metric']
    })
    expect(host.applied()).toHaveLength(1)
    expect(world.workspace.read('score.txt')).toBe('80\n')
  })
})
