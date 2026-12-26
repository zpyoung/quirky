import { afterEach, describe, expect, it } from 'vitest'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import type { LoopAgentPane } from './loop-adaptive-columns'
import type { LoopCaller } from './loop-caller'
import {
  createChangeWorld,
  removeChangeWorlds,
  type ChangeWorld
} from './loop-agent-change.test-support'
import { LoopCriticStore } from './loop-critic-store'
import { settleByResuming } from './loop-person-resume'

afterEach(removeChangeWorlds)

const PERSON: LoopCaller = { kind: 'desktop', paneKey: null, terminalHandle: null }
const AVATAR: LoopCaller = { ...PERSON, kind: 'avatar' }
const BUILDER: LoopCaller = { kind: 'local-cli', paneKey: 'tab-0:a', terminalHandle: null }

function reviewed(world: ChangeWorld): LoopCriticStore {
  const { database, loops } = world.host
  const reviews = new LoopCriticStore(database, loops)
  reviews.file(
    'loop-1',
    {
      scope: 'loop',
      objectiveRevision: 1,
      iteration: { n: 1, attempt: 0 },
      builderSession: 1,
      input: 'tree:a',
      subject: 'read',
      artifacts: [],
      critic: { agent: 'claude', model: 'opus', reportedModel: null },
      outcome: { failure: 'it could not be run', isUnreadable: false }
    },
    { inputAfter: 'tree:a', restoreEpoch: 0 }
  )
  return reviews
}

function resume(
  world: ChangeWorld,
  caller: LoopCaller | undefined,
  raceWorkers: readonly LoopAgentPane[] = []
): void {
  const { loops, agents } = world.host
  settleByResuming(
    { loop: world.row(), caller, raceWorkers, runtime: {} },
    { loops, agents, reviews: reviewed(world) }
  )
}

async function worldAfterFailedStart(pauseDetail: string | null): Promise<ChangeWorld> {
  const world = createChangeWorld()
  world.during.launch = () => {
    throw new Error('codex is not installed')
  }
  await world.change()
  world.host.loops.updateLoop('loop-1', { state: 'paused', pauseDetail })
  return world
}

describe('settleByResuming', () => {
  it.each([
    ["the loop's own agent", BUILDER],
    ['the host itself', undefined]
  ])('gives %s no new review rounds and no second try', async (_name, caller) => {
    const world = await worldAfterFailedStart('critic-rounds-used')
    resume(world, caller)
    expect(world.row().criticReviewedThrough).toBe(0)
    expect(world.host.agents.failedStarts('loop-1')).toHaveLength(1)
  })

  it('takes the agent of a race worker for one of its own', async () => {
    const world = await worldAfterFailedStart('critic-rounds-used')
    const caller: LoopCaller = { kind: 'local-cli', paneKey: 'tab-8:b', terminalHandle: null }
    resume(world, caller, [{ paneKey: 'tab-8:b', ptyId: 'pty-8' }])
    expect(world.row().criticReviewedThrough).toBe(0)
    expect(world.host.agents.failedStarts('loop-1')).toHaveLength(1)
  })

  it('starts the count again for a person who saw that the reviews were used up', async () => {
    const world = await worldAfterFailedStart('critic-rounds-used')
    resume(world, PERSON)
    expect(world.row().criticReviewedThrough).toBe(1)
    expect(world.host.agents.failedStarts('loop-1')).toEqual([])
  })

  it('lets the avatar try a start again, but gives it no new review rounds', async () => {
    const world = await worldAfterFailedStart('critic-rounds-used')
    resume(world, AVATAR)
    expect(world.row().criticReviewedThrough).toBe(0)
    expect(world.host.agents.failedStarts('loop-1')).toEqual([])
  })

  it('leaves the count alone when the loop was paused for something else', async () => {
    const world = await worldAfterFailedStart(null)
    resume(world, PERSON)
    expect(world.row().criticReviewedThrough).toBe(0)
  })

  it.each([
    [PERSON, 'changed'],
    [AVATAR, 'blocked'],
    [BUILDER, 'blocked']
  ])('takes the word that an agent stopped from a person only', async (caller, kind) => {
    const world = createChangeWorld()
    const [old] = world.terminals
    world.during.stop = () => {
      if (old) {
        old.state = 'lost'
      }
    }
    await world.change()
    world.host.loops.updateLoop('loop-1', {
      state: 'paused',
      pauseDetail: 'agent-did-not-stop'
    })
    resume(world, caller)
    expect(await world.settle()).toMatchObject({ kind })
  })

  it.each<[string, Partial<LoopConfig>]>([
    ['its agents were removed', { agents: undefined }],
    ['it became a Standard loop', { agents: undefined, adaptive: undefined, budget: undefined }]
  ])('can still settle a stuck change once %s', async (_name, removed) => {
    const world = createChangeWorld()
    const [old] = world.terminals
    world.during.stop = () => {
      if (old) {
        old.state = 'lost'
      }
    }
    await world.change()
    const { loops } = world.host
    loops.updateLoop('loop-1', { state: 'paused', pauseDetail: 'agent-did-not-stop' })
    loops.updateLoop('loop-1', { config: { ...world.row().config, ...removed } })
    resume(world, PERSON)
    expect(await world.settle()).toMatchObject({ kind: 'changed' })
  })
})
