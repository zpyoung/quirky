import { afterEach, describe, expect, it } from 'vitest'
import { LOW_VALUE_PAUSE } from '../../shared/fork-loops/loop-budget-allocation'
import { CRITIC_ROUNDS_USED } from '../../shared/fork-loops/loop-critic-hold'
import { TESTS_PASS } from './loop-budget.test-support'
import { removeChangeWorlds } from './loop-agent-change.test-support'
import { createPlanWorld, TWO_MEMBERS, type PlanWorld } from './loop-agent-standing.test-support'

afterEach(removeChangeWorlds)

function turns(world: PlanWorld, count: number, turn: Parameters<PlanWorld['work']>[0] = {}): void {
  for (let done = 0; done < count; done += 1) {
    world.work(turn)
  }
}

const [MAIN, SECOND] = TWO_MEMBERS
const withoutSecond = [
  ...(MAIN ? [MAIN] : []),
  ...(SECOND
    ? [
        {
          ...SECOND,
          eligibility: { eligible: false as const, reasons: ['not-installed' as const] }
        }
      ]
    : [])
]

describe('a loop that stalls', () => {
  it('takes the simplest step first, each one only after three more turns without a gain', async () => {
    const world = createPlanWorld()
    turns(world, 2)
    expect(await world.settleOn()).toEqual({ steps: [], end: 'start-iteration' })

    turns(world, 1, { approach: 'cache the parser' })
    expect(await world.settleOn()).toEqual({ steps: ['reset main'], end: 'start-iteration' })
    turns(world, 2)
    expect(await world.settleOn()).toEqual({ steps: [], end: 'start-iteration' })
    turns(world, 1)
    expect(await world.settleOn()).toEqual({ steps: ['new-approach main'], end: 'start-iteration' })
    expect(world.standings.promptLines(world.row()).join('\n')).toContain('"cache the parser"')

    turns(world, 3)
    expect(await world.settleOn()).toEqual({ steps: ['rotate second'], end: 'start-iteration' })
    expect(world.launchedWith.at(-1)).toEqual({
      agent: 'codex',
      launchOverrides: { model: 'gpt-5.5-codex', optionValues: { permissionMode: 'ask' } }
    })
    // the request was made of the agent that is gone
    expect(world.standings.promptLines(world.row())).toEqual([])
    expect(world.host.agents.changes('loop-1').map(({ trigger }) => trigger)).toEqual([
      {
        kind: 'stalled',
        attempts: [1, 2, 3].map((n) => ({ n, attempt: 0 })),
        signals: ['stagnation']
      },
      {
        kind: 'stalled',
        attempts: [4, 5, 6].map((n) => ({ n, attempt: 0 })),
        signals: ['stagnation'],
        approaches: ['cache the parser']
      },
      {
        kind: 'stalled',
        attempts: [7, 8, 9].map((n) => ({ n, attempt: 0 })),
        signals: ['stagnation']
      }
    ])
  })

  it('asks for a new approach at once when its handoff opens a new session every time', async () => {
    const world = createPlanWorld({ config: { handoff: { version: 1, policy: 'clean' } } })
    turns(world, 3)
    expect((await world.settleOn()).steps).toEqual(['new-approach main'])
  })

  it('starts over after a gain', async () => {
    const world = createPlanWorld({ plan: { exploration: 'new-approach', pool: [] } })
    turns(world, 3)
    expect((await world.settleOn()).steps).toEqual(['reset main'])
    turns(world, 1, { disposition: 'advanced' })
    turns(world, 3)
    expect((await world.settleOn()).steps).toEqual(['reset main'])
  })

  it('pauses with the reason once nothing is left, and files it over the first decision', async () => {
    const world = createPlanWorld({ plan: { exploration: 'new-approach', pool: [] } })
    turns(world, 3)
    await world.settleOn()
    turns(world, 3)
    await world.settleOn()
    turns(world, 3)
    const { action, direction } = await world.decide()
    expect(action).toMatchObject({ kind: 'pause', reason: 'no-progress' })
    expect(direction).toMatchObject({
      kind: 'pause',
      reason: 'no-progress',
      detail: 'approaches-tried',
      explanation: { outcome: 'best-effort', reason: 'no-progress' }
    })
    expect(direction.kind === 'pause' && direction.explanation?.detail).not.toBe('approaches-tried')
  })

  it('says that nobody can take over when the others are not allowed to', async () => {
    const world = createPlanWorld()
    world.state.members = withoutSecond
    turns(world, 3)
    await world.settleOn()
    turns(world, 3)
    await world.settleOn()
    turns(world, 3)
    expect((await world.settleOn()).end).toBe('pause no-eligible-agent')
    expect(world.launchedWith.map(({ agent }) => agent)).toEqual(['claude'])
  })

  it('takes the next step at once when one could not be taken', async () => {
    const world = createPlanWorld()
    world.during.launch = () => {
      throw new Error('no terminal')
    }
    turns(world, 3)
    expect(await world.settleOn()).toEqual({
      steps: ['reset main failed', 'new-approach main'],
      end: 'start-iteration'
    })
  })

  it('treats retries the budget calls low value the same way', async () => {
    const world = createPlanWorld()
    turns(world, 2)
    world.state.budget = { work: LOW_VALUE_PAUSE, sampling: null }
    const { direction } = await world.decide()
    expect(direction).toMatchObject({
      kind: 'change-worker',
      request: { step: 'reset', trigger: { kind: 'low-value' } },
      explanation: { outcome: 'iterating', reason: 'agent-change' }
    })
  })

  it('stays paused, and asks nobody, when the person chose to keep going as it is', async () => {
    const world = createPlanWorld({ plan: { exploration: 'keep-going', pool: [] } })
    turns(world, 3)
    const { action, direction } = await world.decide()
    expect(action).toMatchObject({ kind: 'pause', reason: 'no-progress' })
    expect(direction).toEqual({ kind: 'proceed' })
    expect(world.state.asked).toBe(0)
  })

  it('leaves the pause of a critic whose reviews are used up to a person', async () => {
    const world = createPlanWorld()
    turns(world, 3)
    const { explanation } = await world.decide()
    expect(
      await world.director.afterDecision({
        loop: world.row(),
        action: { kind: 'pause', reason: 'no-progress', detail: CRITIC_ROUNDS_USED },
        explanation,
        stands: () => true
      })
    ).toEqual({ kind: 'proceed' })
  })

  it('takes no step about a loop that changed while the host was asked', async () => {
    const world = createPlanWorld()
    turns(world, 3)
    world.state.whileAsking = () => {
      world.host.loops.updateLoop('loop-1', { name: 'Renamed' })
    }
    expect((await world.decide()).direction).toEqual({ kind: 'overtaken' })
    expect(world.host.agents.changes('loop-1')).toEqual([])
  })
})

describe('a fixed rotation', () => {
  const rotating = { exploration: 'keep-going' as const, rotateEvery: 2 }

  it('takes turns in order, and still pauses a loop that stalls', async () => {
    const world = createPlanWorld({ plan: rotating })
    turns(world, 1)
    expect((await world.settleOn()).steps).toEqual([])
    turns(world, 1)
    expect(await world.settleOn()).toEqual({ steps: ['rotate second'], end: 'start-iteration' })
    turns(world, 1)
    expect((await world.settleOn()).end).toMatch(/^pause /)
  })

  it('goes on with the current agent once the allowed changes are used', async () => {
    const world = createPlanWorld({ plan: { ...rotating, maxChanges: 1 } })
    turns(world, 2, { disposition: 'advanced' })
    await world.settleOn()
    world.host.loops.updateLoop('loop-1', {
      config: { ...world.row().config, noProgress: false }
    })
    turns(world, 2, { disposition: 'advanced' })
    expect(await world.settleOn()).toEqual({ steps: [], end: 'start-iteration' })
    expect(world.live()).toEqual(['pty-1'])
  })

  it('pauses once when nobody can take the turn, and waits for the next one after that', async () => {
    const world = createPlanWorld({ plan: rotating, config: { noProgress: false } })
    world.state.members = withoutSecond
    turns(world, 2)
    const { direction } = await world.decide()
    expect(direction).toMatchObject({
      kind: 'pause',
      reason: 'ask-before-next',
      detail: 'no-eligible-agent',
      explanation: { outcome: 'paused' }
    })
    expect(world.changes()).toEqual(['rotate skipped'])
    expect((await world.settleOn()).end).toBe('start-iteration')
    turns(world, 2)
    expect((await world.settleOn()).end).toBe('pause no-eligible-agent')
  })

  it('never takes an item away from the agent that works on it', async () => {
    const world = createPlanWorld({
      plan: rotating,
      config: {
        noProgress: false,
        promptSource: { kind: 'queue', repeatQueue: false },
        adaptive: { ...TESTS_PASS, evidenceScope: 'queue-item' }
      },
      queue: ['first', 'second']
    })
    const { loops } = world.host
    const [first] = loops.listQueue('loop-1')
    const item = first?.id ?? ''
    loops.setQueueItemState('loop-1', item, 'in-flight')
    const claim = loops.listQueue('loop-1')[0]?.claim
    turns(world, 2, { queueClaim: `item:${item}#${claim}` })
    expect(await world.settleOn()).toEqual({ steps: [], end: 'start-iteration' })
    loops.setQueueItemState('loop-1', item, 'done')
    expect(await world.settleOn()).toEqual({ steps: ['rotate second'], end: 'start-iteration' })
  })

  it('does not count the turns from before it was set', async () => {
    const world = createPlanWorld({
      plan: rotating,
      config: { noProgress: false, agents: undefined }
    })
    turns(world, 5)
    const { config } = world.row()
    world.host.loops.updateLoop('loop-1', {
      config: {
        ...config,
        agents: {
          version: 1,
          ...rotating,
          maxChanges: 4,
          pool: [{ id: 'second', agent: 'codex', model: 'gpt-5.5-codex', permissionMode: 'ask' }]
        }
      }
    })
    expect((await world.settleOn()).steps).toEqual([])
    turns(world, 2)
    expect((await world.settleOn()).steps).toEqual(['rotate second'])
  })
})

describe('an agent the settings no longer allow', () => {
  async function withSecondAtWork(): Promise<PlanWorld> {
    const world = createPlanWorld({ config: { noProgress: false } })
    turns(world, 1)
    await world.change()
    const { agents: _removed, ...config } = world.row().config
    world.host.loops.updateLoop('loop-1', { config })
    return world
  }

  it("gets no further prompt, and the loop's own agent takes over without using a change", async () => {
    const world = await withSecondAtWork()
    const used = world.resets()
    expect(await world.settleOn()).toEqual({ steps: ['rotate main'], end: 'start-iteration' })
    expect(world.launchedWith.at(-1)?.agent).toBe('claude')
    expect(world.resets()).toBe(used)
    expect(world.standings.of(world.row()).strategy.changesUsed).toBe(1)
  })

  it('pauses the loop when its own agent does not start, instead of trying for ever', async () => {
    const world = await withSecondAtWork()
    world.during.launch = () => {
      throw new Error('no terminal')
    }
    expect(await world.settleOn()).toEqual({
      steps: ['rotate main failed'],
      end: 'pause own-agent-did-not-start'
    })
    delete world.during.launch
    world.host.agents.clearFailedStarts('loop-1')
    expect((await world.settleOn()).steps).toEqual(['rotate main'])
  })
})

describe('any run of gains and failed starts', () => {
  it('stays inside the allowance and never lets two agents take turns without a gain', async () => {
    // a fixed sequence, so a failure can be repeated
    let seed = 7
    const random = (): number => {
      seed = (seed * 48271) % 2147483647
      return seed / 2147483647
    }
    for (let run = 0; run < 12; run += 1) {
      const world = createPlanWorld({ plan: { maxChanges: 5 } })
      world.during.launch = () => {
        if (random() < 0.3) {
          throw new Error('no terminal')
        }
      }
      let workedSinceGain = new Set(['main'])
      let lastStepAt = -3
      for (let turn = 1; turn <= 25; turn += 1) {
        const isGain = random() < 0.12
        world.work({ disposition: isGain ? 'advanced' : 'unchanged' })
        if (isGain) {
          workedSinceGain = new Set([world.host.agents.working('loop-1')?.member ?? ''])
        }
        const { steps } = await world.settleOn()
        const done = steps.filter((step) => !step.endsWith('failed'))
        if (done.length > 0) {
          expect(turn - lastStepAt).toBeGreaterThanOrEqual(3)
          lastStepAt = turn
        }
        for (const step of done.filter((name) => name.startsWith('rotate'))) {
          const member = step.split(' ')[1] ?? ''
          expect(workedSinceGain).not.toContain(member)
          workedSinceGain.add(member)
        }
        expect(done.length).toBeLessThanOrEqual(1)
      }
      expect(world.standings.of(world.row()).strategy.changesUsed).toBeLessThanOrEqual(5)
    }
  })
})
