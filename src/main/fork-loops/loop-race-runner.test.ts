import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, existsSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { closeHarnessDatabases } from './loop-driver.test-support'
import {
  connect,
  createRaceWorld,
  FILES,
  filesIn,
  LOOP,
  passing,
  policy,
  removeCheckpointDirectories,
  scores,
  scoring,
  stateOf,
  type WorkerHands,
  type WorkerScript
} from './loop-race.test-support'
import { temporaryDirectory } from './loop-checkpoint.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

const approach = { agent: 'claude', model: null, effort: null, hint: null } as const

describe('a race of competing approaches', () => {
  it('checks each distinct result alone and applies the best one once', async () => {
    const world = createRaceWorld({
      files: FILES,
      scripts: [
        scores(60, { 'author-only.txt': 'left behind' }),
        scores(80),
        scores(10, { 'valid.txt': 'no\n' }),
        scores(60)
      ],
      config: { adaptive: scoring }
    })
    world.workspace.write('src/app.ts', 'not committed\n')
    const before = stateOf(world)
    const host = connect(world)
    const race = await host.start()
    const during: Record<string, string>[] = []
    world.onCheck = () => {
      during.push(stateOf(world))
    }
    const ended = await host.drive(race.id)

    expect(ended).toMatchObject({ state: 'applied', reason: null })
    expect(host.workers(race.id).map(({ state }) => state)).toEqual([
      'checked',
      'checked',
      'checked',
      'duplicate'
    ])
    expect(stateOf(world)).toEqual({ ...before, 'score.txt': '60\n' })
    expect(host.applied()).toHaveLength(1)
    // nothing a worker did reached the loop's files before the choice
    expect(during.every((state) => JSON.stringify(state) === JSON.stringify(before))).toBe(true)
    // the start and three results, each in a worktree its author never had
    expect(new Set(world.checks.map(({ root }) => root)).size).toBe(4)
    expect(world.checks.some(({ files }) => files.includes('author-only.txt'))).toBe(false)
    expect(world.worktrees.size).toBe(0)
    expect(world.agents.some(({ isAlive }) => isAlive)).toBe(false)
    expect(world.workspace.git('branch', '--format=%(refname:short)').trim()).toBe('main')
    const [view] = host.races.views(LOOP, 1)
    expect(view).toMatchObject({
      selected: ended.selected,
      gain: { spentUsd: 1, distinct: 3, passing: 2 },
      retained: []
    })
    expect(view?.workers[3]).toMatchObject({ duplicateOf: 1, cost: { usd: 0.25 } })
  })

  it('gives every worker and every check the same files, ignored named outputs included', async () => {
    const seen: string[][] = []
    const look: WorkerScript = ({ read, git, root }) => {
      seen.push([read('src/app.ts'), read('build/model.bin'), git('status', '--porcelain')])
      expect(existsSync(join(root, '.quirky/loops'))).toBe(false)
    }
    const world = createRaceWorld({
      files: FILES,
      scripts: [look, (hands) => (look(hands), hands.write('score.txt', '50\n'))],
      race: { approaches: [{ ...approach, hint: 'Cache the parser.' }, approach] },
      config: {
        adaptive: scoring,
        checkpoints: { ...policy, outputs: ['build/model.bin'] }
      },
      // a setup that leaves its own build must not hide what the loop's workspace holds
      setup: (root) => filesIn(root).write('build/model.bin', 'made by setup')
    })
    world.workspace.write('src/app.ts', 'not committed\n')
    world.workspace.write('new.ts', 'untracked\n')
    world.workspace.write('build/model.bin', 'trained for hours')
    world.workspace.write('.quirky/loops/fix-tests-1.md', 'notes of the loop')
    const outputsAtCheck: string[] = []
    world.onCheck = (_command, root) => {
      outputsAtCheck.push(filesIn(root).read('build/model.bin'))
    }
    const host = connect(world)
    const race = await host.race()

    expect(race.state).toBe('applied')
    expect(seen).toEqual([
      ['not committed\n', 'trained for hours', ''],
      ['not committed\n', 'trained for hours', '']
    ])
    expect(new Set(outputsAtCheck)).toEqual(new Set(['trained for hours']))
    expect(world.workspace.read('build/model.bin')).toBe('trained for hours')
    expect(world.workspace.read('.quirky/loops/fix-tests-1.md')).toBe('notes of the loop')
    const [first, second] = world.prompts.toSorted((a, b) => a.lane - b.lane)
    expect(first?.text).toBe(`${second?.text}\n\nApproach to take: Cache the parser.`)
    expect(first?.text).not.toMatch(/LOOP_|worker|race/i)
  })

  it('keeps a worker from pushing', async () => {
    const remote = temporaryDirectory('remote')
    filesIn(remote).git('init', '-q', '--bare')
    let refusal = ''
    const world = createRaceWorld({
      files: FILES,
      scripts: [
        ({ git }) => {
          try {
            git('push', 'origin', 'HEAD:refs/heads/taken')
          } catch (error) {
            refusal = String(error)
          }
        },
        scores(50)
      ],
      config: { adaptive: scoring }
    })
    world.workspace.git('remote', 'add', 'origin', remote)
    await connect(world).race()
    expect(refusal).toContain('quirky-race-workers-do-not-push')
    expect(filesIn(remote).git('branch', '--list')).toBe('')
  })

  it.each([
    {
      name: 'a protected path it touched',
      winner: scores(10, { 'src/app.ts': 'rewritten\n' }),
      reason: 'it changed protected paths: src/app.ts'
    },
    {
      name: 'a link that a restore could not write',
      winner: ({ root, write }: WorkerHands) => {
        write('score.txt', '10\n')
        symlinkSync('app.ts', join(root, 'src/link.ts'))
      },
      reason: "it can't be applied: src/link.ts: a link, a submodule or a file over 5 MB"
    },
    {
      name: 'an executable bit that a restore could not set',
      winner: ({ root, write }: WorkerHands) => {
        write('score.txt', '10\n')
        chmodSync(join(root, 'valid.txt'), 0o755)
      },
      reason: "it can't be applied: valid.txt: its executable bit changed"
    },
    {
      name: 'a file too large to save',
      winner: scores(10, { 'video.mov': 'x'.repeat(5 * 1024 * 1024 + 1) }),
      reason: "it can't be applied: video.mov: a link, a submodule or a file over 5 MB"
    },
    { name: 'a number nobody can read', winner: scores(Number.NaN), reason: null }
  ])('never picks a result because of $name', async ({ winner, reason }) => {
    const world = createRaceWorld({
      files: FILES,
      scripts: [winner, scores(70)],
      config: { adaptive: scoring, protectedPaths: ['src/app.ts'] }
    })
    const host = connect(world)
    const race = await host.race()
    const [first, second] = host.workers(race.id)
    expect(first).toMatchObject({ state: 'checked', reason })
    expect(race).toMatchObject({ state: 'applied', selected: second?.candidateSeq })
    expect(world.workspace.read('score.txt')).toBe('70\n')
    expect(host.races.views(LOOP, 1)[0]?.workers[0]?.standing).not.toBe('frontier')
  })

  it('keeps the start when nothing beat it', async () => {
    const world = createRaceWorld({
      files: FILES,
      scripts: [scores(98), scores(150), () => undefined],
      config: { adaptive: scoring }
    })
    const host = connect(world)
    const race = await host.race()
    expect(race).toMatchObject({ state: 'kept', reason: 'Nothing beat the start.', selected: null })
    expect(host.workers(race.id).map(({ state }) => state)).toEqual([
      'checked',
      'checked',
      'unchanged'
    ])
    expect(host.checkpointStore.listRestores(LOOP)).toEqual([])
  })

  it('asks when a result wins one signal and loses another', async () => {
    const world = createRaceWorld({
      files: { 'a.txt': 'yes\n', 'b.txt': 'no\n' },
      scripts: [
        ({ write }) => {
          write('a.txt', 'no\n')
          write('b.txt', 'yes\n')
        },
        () => undefined
      ],
      config: { adaptive: passing('a.txt', 'b.txt') }
    })
    const host = connect(world)
    const race = await host.race()
    expect(race.state).toBe('needs-choice')
    expect(host.applied()).toEqual([])
    expect(world.workspace.read('b.txt')).toBe('no\n')
  })

  it('beats a start that fails a constraint with any result that meets it', async () => {
    const world = createRaceWorld({
      files: { ...FILES, 'valid.txt': 'no\n' },
      scripts: [scores(100, { 'valid.txt': 'yes\n' }), scores(10)],
      config: { adaptive: scoring }
    })
    const host = connect(world)
    const race = await host.race()
    expect(race).toMatchObject({
      state: 'applied',
      selected: host.workers(race.id)[0]?.candidateSeq
    })
  })

  it('refuses to race what setup changes, and drops a result whose setup came to something else', async () => {
    const setup = (root: string): void => {
      const { read, write } = filesIn(root)
      if (read('setup.txt') !== 'quiet\n') {
        write('src/app.ts', 'generated\n')
      }
    }
    const noisy = createRaceWorld({
      files: { ...FILES, 'setup.txt': 'loud\n' },
      scripts: [scores(50), scores(60)],
      config: { adaptive: scoring },
      setup
    })
    const refused = await connect(noisy).race()
    expect(refused).toMatchObject({
      state: 'failed',
      reason: expect.stringContaining('its setup changed files that git keeps: src/app.ts')
    })
    expect([noisy.agents, noisy.worktrees.size]).toEqual([[], 0])

    const world = createRaceWorld({
      files: { ...FILES, 'setup.txt': 'quiet\n' },
      scripts: [scores(10, { 'setup.txt': 'loud\n' }), scores(60)],
      config: { adaptive: scoring },
      setup
    })
    const host = connect(world)
    const race = await host.race()
    expect(host.workers(race.id).map(({ state }) => state)).toEqual(['unverified', 'checked'])
    expect(world.workspace.read('score.txt')).toBe('60\n')
  })

  it('races in a repository that skips its setup', async () => {
    const world = createRaceWorld({
      files: FILES,
      scripts: [scores(50), scores(60)],
      config: { adaptive: scoring },
      setup: () => undefined
    })
    world.setupPolicy = 'skip-by-default'
    expect((await connect(world).race()).state).toBe('applied')
  })

  it('does not call the start unbeaten when no result could be checked', async () => {
    const world = createRaceWorld({
      files: FILES,
      scripts: [scores(50), scores(60)],
      config: { adaptive: scoring },
      setup: () => undefined
    })
    world.scripts[0] = (hands) => {
      hands.write('score.txt', '50\n')
      // the results get no setup, so they can't be checked the way the start was
      world.setupPolicy = 'skip-by-default'
    }
    world.scripts[1] = world.scripts[0]
    const host = connect(world)
    const race = await host.race()
    expect(host.workers(race.id)[0]?.state).toBe('unverified')
    expect(race).toMatchObject({
      state: 'kept',
      reason: 'No worker left a result that could be checked.'
    })
  })

  it('tells a person in words what of the start it could not measure', async () => {
    const world = createRaceWorld({
      files: FILES,
      scripts: [scores(50), scores(60)],
      config: { adaptive: scoring }
    })
    world.onCheck = (_command, root) => filesIn(root).write('src/app.ts', 'rewritten by a check\n')
    expect(await connect(world).race()).toMatchObject({
      state: 'failed',
      reason: "Quirky couldn't measure the goal in a fresh copy: its files couldn't be identified"
    })
  })

  it('goes on without a worker that never started or whose end nobody saw', async () => {
    const world = createRaceWorld({
      files: FILES,
      scripts: [scores(10), scores(20), scores(60)],
      config: { adaptive: scoring }
    })
    world.brokenLanes.add(1)
    const host = connect(world)
    const race = await host.start()
    world.scripts[1] = (hands) => {
      hands.write('score.txt', '20\n')
      world.unseenLanes.add(2)
    }
    const ended = await host.drive(race.id)
    expect(ended.state).toBe('applied')
    expect(host.workers(race.id).map(({ state }) => state)).toEqual([
      'failed',
      'unknown-end',
      'checked'
    ])
    expect(world.workspace.read('score.txt')).toBe('60\n')
    const [view] = host.races.views(LOOP, 1)
    expect(view?.retained).toEqual([
      { path: expect.any(String), reason: 'nobody saw its agent stop' }
    ])
    // what never started costs nothing; what may still run has no price yet
    expect(view?.workers.map(({ cost }) => cost.usd)).toEqual([0, 0.25, 0.25])
    expect(view?.workers[1]?.cost.quality).toBe('partial')
    expect(view?.gain?.spentUsd).toBeNull()
    expect(view?.workers.map(({ opId }) => host.races.worker(opId)?.isOver)).toEqual([
      undefined,
      false,
      true
    ])
    expect(world.worktrees.size).toBe(1)
  })

  it('ends a turn that uses up its time and still checks what it left', async () => {
    const world = createRaceWorld({
      files: FILES,
      scripts: [
        (hands) => {
          hands.write('score.txt', '40\n')
          world.skippedMs += 11 * 60_000
          return 'hangs'
        },
        scores(60)
      ],
      config: { adaptive: scoring },
      race: { workerMinutes: 10, waves: 2 }
    })
    const host = connect(world)
    const race = await host.race()
    const [first] = host.workers(race.id)
    expect(first).toMatchObject({ state: 'checked', reason: 'its time was used up' })
    expect(world.agents.some(({ isAlive }) => isAlive)).toBe(false)
  })

  it('gives up on an agent that is not ready within the time of its worker', async () => {
    const world = createRaceWorld({
      files: FILES,
      scripts: [scores(40), scores(60)],
      config: { adaptive: scoring },
      race: { workerMinutes: 10, waves: 2 },
      setup: (root) => {
        world.skippedMs += /-w1-\w+$/.test(root) ? 10 * 60_000 - 1500 : 0
      }
    })
    const host = connect(world)
    const { open } = host.sessions
    host.sessions.open = async (args) => {
      if (args.title.endsWith('worker 1')) {
        await new Promise((resolve) => args.signal.addEventListener('abort', resolve))
        throw new Error('it was stopped while starting')
      }
      return open(args)
    }
    const race = await host.race()
    expect(host.workers(race.id)).toMatchObject([
      { state: 'failed', reason: 'its time was used up before it could start' },
      { state: 'checked' }
    ])
  })

  it('builds the next wave on the best checked result only', async () => {
    const found: string[] = []
    const improveBy =
      (change: number, valid = 'yes'): WorkerScript =>
      ({ read, write }) => {
        const score = Number(read('score.txt'))
        found.push(read('score.txt').trim())
        write('score.txt', `${score - change}\n`)
        write('valid.txt', `${valid}\n`)
      }
    const world = createRaceWorld({
      files: FILES,
      scripts: [improveBy(20), improveBy(60, 'no'), improveBy(20)],
      race: { waves: 3 },
      config: { adaptive: scoring }
    })
    const host = connect(world)
    const race = await host.race()
    expect(found).toEqual(['100', '80', '80'])
    expect(world.workspace.read('score.txt')).toBe('60\n')
    const [first, second, third] = host.workers(race.id)
    expect([first?.parentSeq, second?.parentSeq, third?.parentSeq]).toEqual([
      race.start?.checkpoint,
      first?.candidateSeq,
      first?.candidateSeq
    ])
  })

  it('refuses before it makes or holds anything when the budget does not cover every worker', async () => {
    const world = createRaceWorld({
      files: FILES,
      scripts: [scores(50), scores(60), scores(70)],
      config: { adaptive: scoring },
      race: { workerCostUsd: 1 }
    })
    const host = connect(world, { limits: { maxCostUsd: 2.5 } })
    await expect(host.start()).rejects.toThrow("doesn't cover every worker")
    expect(host.races.openRace(LOOP)).toBeNull()
    expect(host.ledger.read(host.row()).operations).toEqual([])
    expect(world.worktrees.size).toBe(0)
  })

  it('takes one queue item for the whole race and finishes none', async () => {
    const world = createRaceWorld({
      files: FILES,
      scripts: [({ write }) => write('score.txt', '50\nLOOP_DONE\n'), scores(60)],
      queue: ['speed up the parser', 'then the printer'],
      config: { adaptive: scoring, promptSource: { kind: 'queue', repeatQueue: false } }
    })
    const host = connect(world)
    const [item] = host.store.listQueue(LOOP)
    const race = await host.drive((await host.start()).id, { queueItemId: item?.id ?? '' })
    expect(race.start?.prompt).toBe('speed up the parser')
    expect(host.store.listQueue(LOOP).map(({ state }) => state)).toEqual(['in-flight', 'pending'])
  })

  it('takes what is left when its queue item was removed before it could start', async () => {
    const world = createRaceWorld({
      files: FILES,
      scripts: [scores(60), scores(80)],
      queue: ['speed up the parser', 'then the printer'],
      config: { adaptive: scoring, promptSource: { kind: 'queue', repeatQueue: false } }
    })
    const host = connect(world)
    const source = { queueItemId: 'removed-meanwhile' }
    const race = await host.drive((await host.start()).id, source)
    expect(race).toMatchObject({ state: 'applied', start: { prompt: 'speed up the parser' } })

    for (const { id } of host.store.listQueue(LOOP)) {
      host.store.setQueueItemState(LOOP, id, 'done')
    }
    const last = await host.start()
    expect(await host.drive(last.id, source)).toMatchObject({
      state: 'failed',
      reason: expect.stringContaining('loop finished')
    })
  })
})
