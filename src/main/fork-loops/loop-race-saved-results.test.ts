import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RACE_REASONS } from '../../shared/fork-loops/loop-race-reasons'
import { closeHarnessDatabases } from './loop-driver.test-support'
import {
  connect,
  createRaceWorld,
  FILES,
  filesIn,
  LOOP,
  onceAllWork,
  removeCheckpointDirectories,
  scores,
  scoring,
  type RaceHost,
  type RaceWorld,
  type WorkerScript
} from './loop-race.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

const MINUTE = 60_000

const worldOf = (...scripts: WorkerScript[]): RaceWorld =>
  createRaceWorld({ files: FILES, scripts, config: { adaptive: scoring } })

const commitAll = (root: string): void => {
  const { git } = filesIn(root)
  git('add', '-A')
  git('-c', 'user.name=a', '-c', 'user.email=a@b', 'commit', '-q', '-m', 'one')
}

/** The file `path` of what worker `lane` left, copied out as a person would. */
async function exported(host: RaceHost, lane: number, path: string): Promise<string> {
  const [race] = host.races.views(LOOP, 1)
  const seq = race?.workers[lane - 1]?.candidate ?? 0
  expect(race?.saved).toContain(seq)
  const { path: directory } = await host.restores.export(host.row(), seq)
  return readFileSync(join(directory, path), 'utf8')
}

describe('a result a race did not apply', () => {
  it('is said to be better, and can be copied out, when it could not be written', async () => {
    const world = worldOf(scores(10, { 'video.mov': 'x'.repeat(6 * 1024 * 1024) }), () => undefined)
    const host = connect(world)
    expect(await host.race()).toMatchObject({
      state: 'kept',
      reason: RACE_REASONS['better-not-writable']
    })
    expect(world.worktrees.size).toBe(0)
    expect(await exported(host, 1, 'score.txt')).toBe('10\n')
    expect(world.workspace.read('score.txt')).toBe('100\n')

    // only the last race keeps its results
    world.scripts[0] = () => undefined
    const seq = host.races.views(LOOP, 1)[0]?.workers[0]?.candidate ?? 0
    await host.race()
    await expect(host.restores.export(host.row(), seq)).rejects.toThrow('no longer kept')
  })

  it('can still be copied out after a race that only compares the two ways of working', async () => {
    const host = connect(worldOf(scores(60), scores(80)))
    const { id } = await host.race()
    const [first] = host.races.views(LOOP, 1)
    const seq = first?.workers[1]?.candidate ?? 0
    const again = await host.start({ purpose: 'compare', compareWith: id, waves: 2 })
    expect((await host.drive(again.id)).state).toBe('compared')
    expect(host.races.views(LOOP, 2)[1]?.saved).toContain(seq)
    const { path } = await host.restores.export(host.row(), seq)
    expect(readFileSync(join(path, 'score.txt'), 'utf8')).toBe('80\n')
  })

  it('waits to be checked when the race ran out of time, and starts no worker for that', async () => {
    const world = worldOf(scores(60), scores(80))
    const host = connect(world)
    const { id, config } = await host.start()
    let isOver = false
    world.onCheck = () => {
      if (world.prompts.length === 2 && !isOver) {
        isOver = true
        world.skippedMs += config.wallMinutes * MINUTE
      }
    }
    world.scripts[1] = onceAllWork(world, (hands) => {
      world.skippedMs += config.wallMinutes * MINUTE
      return scores(80)(hands)
    })
    const waiting = await host.drive(id)
    expect(waiting).toMatchObject({ state: 'interrupted', reason: RACE_REASONS['out-of-time'] })
    expect(host.workers(id).map(({ state }) => state)).toEqual(['submitted', 'submitted'])

    host.races.checkSaved(id, waiting.revision)
    expect((await host.drive(id)).state).toBe('applied')
    expect(world.workspace.read('score.txt')).toBe('60\n')
    expect(world.prompts).toHaveLength(2)
  })

  it('is not called unbeaten when another one could not be checked', async () => {
    const world = worldOf(scores(150), scores(50))
    const host = connect(world)
    const race = await host.start()
    const { createManagedWorktree } = host.worktreeRuntime
    host.worktreeRuntime.createManagedWorktree = async (request) => {
      const created = await createManagedWorktree(request)
      return request.displayName?.endsWith('check of 2')
        ? { ...created, warning: 'the disk is full' }
        : created
    }
    expect(await host.drive(race.id)).toMatchObject({
      state: 'kept',
      reason: RACE_REASONS['some-unchecked']
    })
    expect(await exported(host, 2, 'score.txt')).toBe('50\n')
  })

  it('says so when a folder took the place of a file, or a file that of a folder', async () => {
    const swap: WorkerScript = ({ write, git }) => {
      git('rm', '-q', '-r', 'src', 'valid.txt')
      write('src', 'one file\n')
      write('valid.txt/index.txt', 'yes\n')
      write('score.txt', '10\n')
    }
    const host = connect(worldOf(swap, () => undefined))
    const race = await host.race()
    const reason = host.workers(race.id)[0]?.reason ?? ''
    expect(reason).toContain("src: a folder and a file took each other's place")
    expect(reason).toContain("valid.txt: a folder and a file took each other's place")
    expect(reason).not.toContain('5 MB')
  })

  it('never wins with a file whose name only changed its case, where the disk sees no difference', async () => {
    const world = worldOf((hands) => {
      scores(10)(hands)
      hands.git('mv', 'src/app.ts', 'src/App.ts')
      commitAll(hands.root)
    }, scores(60))
    // as git sets it on such a disk
    world.workspace.git('config', 'core.ignorecase', 'true')
    const host = connect(world)
    const race = await host.race()
    expect(host.workers(race.id)[0]?.reason).toContain('src/App.ts: only the case of its name')
    expect(race).toMatchObject({
      state: 'applied',
      selected: host.workers(race.id)[1]?.candidateSeq
    })
    expect(world.workspace.read('src/app.ts')).toBe('original\n')
  })
})

describe('a git repository inside the workspace', () => {
  it('stops a race before it starts, also when git does not track it', async () => {
    const world = worldOf(scores(60), scores(80))
    world.workspace.write('nested/a.txt', 'mine\n')
    const nested = join(world.workspace.root, 'nested')
    filesIn(nested).git('init', '-q')
    commitAll(nested)
    const host = connect(world)
    await expect(host.start()).rejects.toThrow('nested')
    expect(host.raceStore.list(LOOP)).toEqual([])
    expect(world.worktrees.size).toBe(0)
  })

  it('is refused as well when it only appeared after the race was asked for', async () => {
    const world = worldOf(scores(60), scores(80))
    const host = connect(world)
    const race = await host.start()
    world.workspace.write('nested/a.txt', 'mine\n')
    const nested = join(world.workspace.root, 'nested')
    filesIn(nested).git('init', '-q')
    commitAll(nested)
    expect(await host.drive(race.id)).toMatchObject({
      state: 'failed',
      reason: expect.stringContaining('nested')
    })
    expect([world.prompts, world.worktrees.size]).toEqual([[], 0])
  })

  it('keeps the copy of a worker that made one, because its files are saved nowhere else', async () => {
    let made = ''
    const world = worldOf((hands) => {
      scores(10, { 'app/main.ts': 'all of it\n' })(hands)
      made = join(hands.root, 'app')
      filesIn(made).git('init', '-q')
      commitAll(made)
    }, scores(60))
    const host = connect(world)
    const race = await host.race()
    expect(host.workers(race.id)[0]).toMatchObject({
      state: 'failed',
      reason: expect.stringContaining('app')
    })
    expect(race.state).toBe('applied')
    expect(world.workspace.read('score.txt')).toBe('60\n')
    expect(existsSync(join(made, 'main.ts'))).toBe(true)
    expect(host.races.views(LOOP, 1)[0]?.retained).toHaveLength(1)
  })
})

describe('the copy of a worker whose agent changed its comment', () => {
  const noted =
    (world: () => RaceWorld, score: number): WorkerScript =>
    (hands) => {
      const own = [...world().worktrees.values()].find(({ path }) => path === hands.root)
      if (own) {
        own.comment = 'fix implemented; running tests'
      }
      return scores(score)(hands)
    }

  it('is removed once its files are saved', async () => {
    const world: RaceWorld = worldOf(
      noted(() => world, 60),
      noted(() => world, 80)
    )
    const host = connect(world)
    expect((await host.race()).state).toBe('applied')
    expect(world.worktrees.size).toBe(0)
  })

  it('stays when it holds other files than the saved ones', async () => {
    const world: RaceWorld = worldOf(
      noted(() => world, 60),
      scores(80)
    )
    const host = connect(world)
    const { listManagedWorktrees } = host.worktreeRuntime
    host.worktreeRuntime.listManagedWorktrees = async (...args) => {
      for (const { path, comment } of world.worktrees.values()) {
        if (comment.startsWith('fix')) {
          filesIn(path).write('src/app.ts', 'a person went on here\n')
        }
      }
      return listManagedWorktrees(...args)
    }
    await host.race()
    expect(world.worktrees.size).toBe(1)
  })
})

it('leaves the copy of a worker alone when someone starts on it while its removal waits', async () => {
  const world = worldOf(scores(60), scores(80))
  const host = connect(world)
  const { removeManagedWorktree } = host.worktreeRuntime
  host.worktreeRuntime.removeManagedWorktree = (selector, options) => {
    const path = world.worktrees.get(selector.replace(/^id:/, ''))?.path ?? ''
    if (path.includes('-race-w1-')) {
      filesIn(path).write('mine.txt', 'an hour of work\n')
    }
    return removeManagedWorktree(selector, options)
  }
  expect((await host.race()).state).toBe('applied')
  expect([...world.worktrees.values()].map(({ path }) => filesIn(path).read('mine.txt'))).toEqual([
    'an hour of work\n'
  ])
  expect(host.races.views(LOOP, 1)[0]?.retained).toMatchObject([
    { reason: expect.stringContaining('its files changed after Quirky saved them') }
  ])
})
