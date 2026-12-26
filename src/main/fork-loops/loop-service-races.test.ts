import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import type { LoopCaller } from './loop-caller'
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
  type RaceWorld,
  type WorkerScript
} from './loop-race.test-support'
import { heldBack, PERSON, serve } from './loop-racing-service.test-support'
import { scriptedAssessor } from './loop-rubric.test-support'
import { codeOf } from './loop-service.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

const reachesGoal: WorkerScript = ({ write }) => write('goal.txt', 'yes\n')
const triesSomething: WorkerScript = ({ write }) => write('src/app.ts', 'something else\n')

/** A loop whose goal is met once `goal.txt` says yes, and which asks before each new iteration. */
function aimingWorld(scripts: WorkerScript[], config: Partial<LoopConfig> = {}): RaceWorld {
  return createRaceWorld({
    files: { ...FILES, 'goal.txt': 'no\n' },
    scripts,
    config: { adaptive: passing('goal.txt'), askBeforeNext: true, ...config }
  })
}

const isAnyoneAtWork = ({ agents }: RaceWorld): boolean => agents.some(({ isAlive }) => isAlive)

/** A race whose second worker would reach the goal but is still at work. */
async function racing(options: Parameters<typeof serve>[1] = {}) {
  const work = heldBack()
  const world = aimingWorld([
    triesSomething,
    async (hands) => {
      await work.wait(hands.signal)
      await reachesGoal(hands)
    }
  ])
  const h = serve(world, options)
  await h.workOnce()
  await h.ask()
  // a pause keeps a worker without its prompt from starting
  await h.until(() => work.seen.hasBegun && world.prompts.length === 2)
  return { world, work, h }
}

/** The same race, paused by a person before its result was applied. */
async function pausedMidRace(options: Parameters<typeof serve>[1] = {}) {
  const { h, work, world } = await racing(options)
  await h.service.pause(LOOP, 'after-iteration')
  work.finish()
  await h.until(() => h.row().state === 'paused')
  const race = h.latestRace()
  if (race?.state !== 'needs-choice') {
    throw new Error(`the race is ${race?.state}`)
  }
  return { h, world, race }
}

describe('a race someone asks for', () => {
  it('starts a paused loop, whose own check of the applied files is charged to their worker', async () => {
    const h = serve(aimingWorld([triesSomething, reachesGoal]))
    await h.workOnce()
    await h.ask()
    await h.until(() => h.row().state === 'completed')

    const race = h.latestRace()
    expect(race).toMatchObject({ state: 'applied', trigger: 'person' })
    // the race took the place of the second iteration
    expect(h.prompts).toHaveLength(1)
    const winner = h
      .workers(race?.id ?? '')
      .find(({ candidateSeq }) => candidateSeq === race?.selected)
    const { operations } = h.ledger.read(h.row()).state
    const own = Object.values(operations).filter(({ request }) => request.round === winner?.opId)
    // once while it competed, and once more in the loop's own files
    expect(own.map(({ request }) => request.kind)).toEqual(['check', 'check'])
    expect(h.service.get(LOOP)?.race).toMatchObject({ id: race?.id, state: 'applied' })
  })

  it('leaves its result to the critic, and asks before the loop works on an objection', async () => {
    const agents: LoopConfig['agents'] = {
      version: 1,
      exploration: 'keep-going',
      pool: [],
      maxChanges: 4,
      critic: {
        agent: 'claude',
        model: 'opus',
        artifacts: [{ id: 'diff', kind: 'diff' }],
        maxRounds: 2
      }
    }
    const requirement = 'Explain the answer'
    const critic = scriptedAssessor([
      {
        objections: [
          { claim: 'No reason.', requirement, artifact: 'diff', quote: '+without a reason' }
        ]
      },
      {
        objections: [],
        earlier: [
          { finding: 'r1-1', state: 'fixed', artifact: 'diff', quote: '+because it adds up' }
        ]
      }
    ])
    const world = aimingWorld(
      [triesSomething, ({ write }) => write('goal.txt', 'yes\nwithout a reason\n')],
      { agents }
    )
    const h = serve(world, { actsOnPlans: { critic } })
    await h.workOnce()
    await h.ask()
    await h.until(() => h.row().state === 'paused' && h.latestRace()?.state === 'applied')
    expect(world.workspace.read('goal.txt')).toContain('without a reason')
    expect(h.row().pauseReason).toBe('ask-before-next')
    const race = h.latestRace()
    const winner = h
      .workers(race?.id ?? '')
      .find(({ candidateSeq }) => candidateSeq === race?.selected)
    const { operations } = h.ledger.read(h.row()).state
    const reviews = Object.values(operations).filter(({ request }) => request.kind === 'reviewer')
    expect(reviews.map(({ request }) => request.round)).toEqual([winner?.opId])

    h.steps.push(() => {
      world.workspace.write('goal.txt', 'yes\nbecause it adds up\n')
      return { kind: 'settled', settledAt: h.evidence.now() }
    })
    await h.service.resume(LOOP, {}, PERSON)
    await h.until(() => h.row().state === 'completed')
    expect(h.prompts).toHaveLength(2)
    expect(h.prompts[1]?.prompt).toContain('No reason.')
    expect(critic.run).toHaveBeenCalledTimes(2)
  })

  it('takes its turn at once while the loop waits for its interval', async () => {
    const h = serve(
      aimingWorld([triesSomething, reachesGoal], {
        askBeforeNext: false,
        pacing: { kind: 'interval', minutes: 60, anchor: 'from-end' }
      })
    )
    await h.service.resume(LOOP, {}, PERSON)
    await h.until(() => h.row().nextIterationAt !== null)
    await h.ask()
    await h.until(() => h.row().state === 'completed')
    expect(h.latestRace()?.state).toBe('applied')
  })

  it('charges the time of its workers, and not the time the loop waited for them as well', async () => {
    const MINUTES = 60_000
    const both = [heldBack(), heldBack()]
    const world = aimingWorld(
      both.map(({ wait }) => async ({ signal }) => {
        await wait(signal)
      })
    )
    const h = serve(world)
    await h.workOnce()
    await h.ask()
    await h.until(() => both.every(({ seen }) => seen.hasBegun))
    world.skippedMs += 5 * MINUTES
    both.forEach(({ finish }) => finish())
    await h.until(() => h.row().state === 'paused')
    const spent = Object.values(h.ledger.read(h.row()).state.operations).reduce(
      (total, { activeMs }) => total + (activeMs ?? 0),
      0
    )
    expect(spent).toBeGreaterThanOrEqual(10 * MINUTES)
    expect(spent).toBeLessThan(11 * MINUTES)
  })

  it.each(['cancel', 'keep-current'] as const)(
    'leaves the loop as it was when it is taken back before it starts (%s)',
    async (kind) => {
      const world = aimingWorld([triesSomething, reachesGoal], { askBeforeNext: false })
      const h = serve(world)
      const pausing = () => {
        void h.service.pause(LOOP, 'after-iteration')
        return { kind: 'settled' as const, settledAt: h.evidence.now() }
      }
      h.steps.push(pausing)
      await h.service.resume(LOOP, {}, PERSON)
      await h.until(() => h.row().state === 'paused')
      h.typing.busy = Number.POSITIVE_INFINITY
      const { id: raceId } = await h.ask()
      await h.until(
        () => h.store.listDecisions(LOOP, 1).at(-1)?.explanation.reason === 'user-typing'
      )
      const revision = h.raceStore.require(raceId).revision
      await h.operations.answerRace({ loopId: LOOP, raceId, revision, answer: { kind } }, PERSON)
      h.typing.busy = 0
      await h.until(() => h.row().state === 'paused')
      expect(h.row().pauseReason).toBe('user')
      expect(h.prompts).toHaveLength(1)

      // that was about this race only, so the loop can be resumed as ever
      h.steps.push(pausing)
      await h.service.resume(LOOP, {}, PERSON)
      await h.until(() => h.row().state === 'paused')
      expect(h.prompts).toHaveLength(2)
    }
  )

  it('does not override a pause that came first', async () => {
    const h = serve(
      aimingWorld([triesSomething, reachesGoal], {
        askBeforeNext: false,
        pacing: { kind: 'interval', minutes: 60, anchor: 'from-end' }
      })
    )
    await h.service.resume(LOOP, {}, PERSON)
    await h.until(() => h.row().nextIterationAt !== null)
    const race = await h.start()
    await h.service.pause(LOOP, 'after-iteration')
    await h.until(() => h.row().state === 'paused')
    await h.service.wake(LOOP, PERSON)
    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'user' })
    expect(h.raceStore.require(race.id)).toMatchObject({
      state: 'cancelled',
      reason: expect.stringContaining('paused before')
    })
  })
})

describe('a race that is paused, stopped or closed half-way', () => {
  it.each(['pause', 'stop'] as const)(
    'sends no prompt after a %s that came while its copies were made',
    async (how) => {
      const world = aimingWorld([triesSomething, reachesGoal])
      const h = serve(world)
      await h.workOnce()
      const { createManagedWorktree } = h.worktreeRuntime
      let copies = 0
      h.worktreeRuntime.createManagedWorktree = async (request) => {
        const created = await createManagedWorktree(request)
        copies += 1
        // the first copy measures the start
        if (copies === 2) {
          await h.service[how](LOOP, 'after-iteration')
        }
        return created
      }
      await h.ask()
      await h.until(() => h.row().state === (how === 'pause' ? 'paused' : 'stopped'))
      expect(world.prompts).toEqual([])
      expect(h.latestRace()).toMatchObject({ state: 'cancelled' })
      await h.until(() => world.worktrees.size === 0)
      expect(isAnyoneAtWork(world)).toBe(false)
      const { operations } = h.ledger.read(h.row()).state
      const held = Object.values(operations).filter(({ state }) => state === 'reserved')
      expect(held).toEqual([])
    }
  )

  it('leaves the loop paused as it was when a person cancels it, and says why', async () => {
    const { h, world } = await racing()
    const race = h.latestRace()
    const answer = { kind: 'cancel' } as const
    await h.operations.answerRace(
      { loopId: LOOP, raceId: race?.id ?? '', revision: race?.revision ?? 0, answer },
      PERSON
    )
    await h.until(() => h.row().state === 'paused')
    expect(isAnyoneAtWork(world)).toBe(false)
    expect(h.row().pauseReason).toBe('ask-before-next')
    expect(h.store.listDecisions(LOOP, 1).at(-1)?.explanation.reason).toBe('ask-before-next')
  })

  it('applies nothing once paused, and holds the loop until a person answers', async () => {
    const { h, world, race } = await pausedMidRace()
    expect(h.row().pauseReason).toBe('user')
    expect(world.workspace.read('goal.txt')).toBe('no\n')
    expect(await codeOf(h.service.resume(LOOP, {}, PERSON))).toBe('loop_decision_required')

    const { token, files } = await h.restores.preview(h.row(), race.selected ?? 0)
    await h.operations.answerRace(
      {
        loopId: LOOP,
        raceId: race.id,
        revision: race.revision,
        answer: {
          kind: 'apply',
          checkpoint: race.selected ?? 0,
          token,
          paths: files.map(({ path }) => path)
        }
      },
      PERSON
    )
    await h.service.resume(LOOP, {}, PERSON)
    await h.until(() => h.row().state === 'completed')
    expect(h.prompts).toHaveLength(1)
    expect(h.applied()).toHaveLength(1)
  })

  it('refuses a stop that was read before another device answered the race', async () => {
    const { h, race } = await pausedMidRace()
    const stale = { expectedRevision: h.row().revisions.action }
    const answer = { kind: 'keep-current' } as const
    await h.operations.answerRace(
      { loopId: LOOP, raceId: race.id, revision: race.revision, answer },
      PERSON
    )
    expect(await codeOf(h.service.stop(LOOP, 'now', stale))).toBe('loop_changed')
    expect(h.row().state).toBe('paused')
  })

  it('asks nobody any more once the loop was stopped while an answer was at work', async () => {
    const { h, world, race } = await pausedMidRace()
    const checkpoint = race.selected ?? 0
    const { token, files } = await h.restores.preview(h.row(), checkpoint)
    world.workspace.write('goal.txt', 'mine\n')
    const paths = files.map(({ path }) => path)
    const answer = { kind: 'apply', checkpoint, token, paths } as const
    const answering = h.operations.answerRace(
      { loopId: LOOP, raceId: race.id, revision: race.revision, answer },
      PERSON
    )
    await h.service.stop(LOOP, 'now')
    expect(await answering).toMatchObject({ state: 'cancelled' })
    expect(world.workspace.read('goal.txt')).toBe('mine\n')
  })

  it.each(['now', 'after-iteration'] as const)(
    'is over when the loop is stopped %s, and leaves no agent or copy behind',
    async (mode) => {
      const { h, work, world } = await racing()
      await h.service.stop(LOOP, mode)
      if (mode === 'after-iteration') {
        work.finish()
      }
      await h.until(() => h.row().state === 'stopped')
      await h.until(() => world.worktrees.size === 0)
      expect(h.latestRace()?.state).toBe('cancelled')
      expect(isAnyoneAtWork(world)).toBe(false)
      expect(world.workspace.read('goal.txt')).toBe('no\n')
    }
  )

  it('waits for a person after the app closed, and starts no worker again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { h, world } = await racing()
    await h.service.shutdown()
    expect(warn).not.toHaveBeenCalled()
    expect(isAnyoneAtWork(world)).toBe(false)

    const next = serve(world)
    next.service.start()
    expect(next.latestRace()?.state).toBe('interrupted')
    expect(await codeOf(next.service.resume(LOOP, {}, PERSON))).toBe('loop_decision_required')
    expect(world.prompts).toHaveLength(2)
    warn.mockRestore()
  })
})

describe('a host that died during a race', () => {
  it('ends the agents it left behind before anyone resumes the loop', async () => {
    const { world, h } = await racing({
      diesAfterCommit: (database) =>
        database.prepare('SELECT state FROM loops WHERE pause_requested = 1').get() !== undefined
    })
    await h.service.pause(LOOP, 'after-iteration').catch(() => undefined)
    expect(h.database.isDead).toBe(true)
    expect(isAnyoneAtWork(world)).toBe(true)

    const next = serve(world)
    next.service.start()
    await next.until(() => next.latestRace()?.state === 'interrupted')
    expect(isAnyoneAtWork(world)).toBe(false)
    expect(world.prompts).toHaveLength(2)
  })

  const hasStopped: NonNullable<Parameters<typeof connect>[1]>['diesAfterCommit'] = (database) =>
    database.prepare("SELECT id FROM loops WHERE state = 'stopped'").get() !== undefined

  it('has ended the race together with the paused loop someone stopped', async () => {
    const { h, world } = await pausedMidRace({ diesAfterCommit: hasStopped })
    await h.service.stop(LOOP, 'now').catch(() => undefined)
    expect(connect(world).raceStore.list(LOOP)).toMatchObject([{ state: 'cancelled' }])
  })

  it('ends the race of a loop that had already ended', async () => {
    const { h, work, world } = await racing({ diesAfterCommit: hasStopped })
    await h.service.stop(LOOP, 'after-iteration')
    work.finish()
    await vi.waitFor(() => expect(h.database.isDead).toBe(true), { timeout: 15_000 })
    const next = serve(world)
    expect(next.latestRace()?.state).toBe('needs-choice')
    next.service.start()
    await next.until(() => next.latestRace()?.state === 'cancelled')
  })
})

describe('while a race is open', () => {
  it('refuses an edit of what it is judged by, and takes any other', async () => {
    const { h } = await pausedMidRace()
    const adaptive = passing('valid.txt')
    expect(await codeOf(h.service.edit(LOOP, { adaptive }, {}, PERSON))).toBe(
      'loop_invalid_transition'
    )
    await expect(h.service.edit(LOOP, { name: 'Renamed' }, {}, PERSON)).resolves.toMatchObject({
      name: 'Renamed'
    })
  })
})

it("lets a race's worker resume, edit or feed the loop no more than the loop's own agent", async () => {
  const world = aimingWorld([triesSomething, triesSomething])
  const h = serve(world)
  await h.workOnce()
  await h.ask()
  await h.until(() => h.row().state === 'paused')
  expect(h.latestRace()?.state).toBe('kept')
  const paneKey = world.agents[0]?.binding.paneKey ?? null
  const worker: LoopCaller = { ...PERSON, paneKey }
  const refused = [
    h.service.resume(LOOP, {}, worker),
    h.service.edit(LOOP, { caps: { maxIterations: 50 } }, {}, worker),
    h.service.queue(LOOP, { op: 'add', body: 'more' }, worker),
    h.service.checkpoints().keepCurrent(LOOP, worker)
  ]
  expect(await Promise.all(refused.map(codeOf))).toEqual(refused.map(() => 'loop_limit_refused'))
})

describe('a loop that stalls and may race', () => {
  const stallingWorld = (config: Partial<LoopConfig> = {}): RaceWorld =>
    createRaceWorld({
      files: FILES,
      scripts: [scores(98), scores(120)],
      race: { onStall: true },
      config: { adaptive: scoring, noProgress: true, ...config }
    })
  /** Each iteration changes a file and gets the goal nowhere. */
  const stall = (h: ReturnType<typeof serve>, world: RaceWorld) => {
    for (const n of [1, 2, 3]) {
      h.steps.push(() => {
        world.workspace.write('src/app.ts', `try ${n}\n`)
        return { kind: 'settled', settledAt: h.evidence.now() }
      })
    }
    return h.service.resume(LOOP, {}, PERSON)
  }

  it('races first, and pauses for the stall when that did not help', async () => {
    const world = stallingWorld()
    const h = serve(world)
    await stall(h, world)
    await h.until(() => h.row().state === 'paused')
    expect(h.row().pauseReason).toBe('no-progress')
    expect(h.raceStore.list(LOOP)).toMatchObject([{ trigger: 'stall', state: 'kept' }])
    expect(h.prompts).toHaveLength(3)
  })

  it('takes the next step of its agent plan after a race that did not help', async () => {
    const agents: LoopConfig['agents'] = {
      version: 1,
      exploration: 'new-approach',
      pool: [],
      maxChanges: 4
    }
    const world = stallingWorld({ agents })
    const h = serve(world, { actsOnPlans: {} })
    h.notifications.length = 0
    await stall(h, world)
    h.steps.push(() => {
      void h.service.pause(LOOP, 'after-iteration')
      return { kind: 'settled', settledAt: h.evidence.now() }
    })
    await h.until(() => h.row().state === 'paused')
    expect(h.row().pauseReason).toBe('user')
    expect(h.raceStore.list(LOOP)).toMatchObject([{ trigger: 'stall', state: 'kept' }])
    expect(h.deps.agentServices?.agents.changes(LOOP)).toMatchObject([{ step: 'new-approach' }])
    expect(h.prompts).toHaveLength(4)
  })

  it('does not start a race while a person works in its tab', async () => {
    const world = stallingWorld()
    const h = serve(world)
    world.onCheck = () => {
      h.typing.busy = h.prompts.length === 3 ? Number.POSITIVE_INFINITY : 0
    }
    await stall(h, world)
    await h.until(() => h.store.listDecisions(LOOP, 1).at(-1)?.explanation.reason === 'user-typing')
    expect(h.raceStore.list(LOOP)).toEqual([])
    h.typing.busy = 0
    await h.until(() => h.row().state === 'paused')
    expect(h.raceStore.list(LOOP)).toMatchObject([{ trigger: 'stall', state: 'kept' }])
  })
})
