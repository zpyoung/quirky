import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LoopAgentPlan, LoopCritic } from '../../shared/fork-loops/loop-agent-plan'
import { CRITIC_ROUNDS_USED, CRITIC_SIGNAL_ID } from '../../shared/fork-loops/loop-critic-hold'
import { closeHarnessDatabases, PASS } from './loop-driver.test-support'
import { createPlannedLoop, resume, type PlannedLoop } from './loop-planned-driver.test-support'
import { scriptedAssessor } from './loop-rubric.test-support'

afterEach(closeHarnessDatabases)

const CRITIC: LoopCritic = {
  agent: 'claude',
  model: 'opus',
  artifacts: [{ id: 'tests', kind: 'test-report' }],
  maxRounds: 2
}
const PLAN: LoopAgentPlan = {
  version: 1,
  exploration: 'keep-going',
  pool: [],
  maxChanges: 4,
  critic: CRITIC
}
const OBJECTION = {
  claim: 'It divides by zero.',
  requirement: 'an empty list has a mean of 0',
  artifact: 'tests',
  quote: 'Check tests passed.'
}
const CLEAR = { objections: [] }
const FIXED = {
  objections: [],
  earlier: [{ finding: 'r1-1', state: 'fixed', artifact: 'tests', quote: 'run 2 passed' }]
}

/** A loop whose checks always pass, so only its critic can hold the work back. */
function reviewedLoop(replies: Parameters<typeof scriptedAssessor>[0]) {
  const critic = scriptedAssessor(replies)
  const loop: PlannedLoop = createPlannedLoop({
    actsOnPlans: { critic },
    config: { agents: PLAN },
    checks: Array.from({ length: 10 }, (_, run) => ({
      ...PASS,
      stdoutTail: `run ${run + 1} passed`
    })),
    tree: () => `tree-${loop.prompts.length}`
  })
  return { loop, critic }
}

describe('a loop with a critic', () => {
  it('goes back to work on an objection and ends once the critic saw the fix', async () => {
    const { loop, critic } = reviewedLoop([{ objections: [OBJECTION] }, FIXED])
    await loop.run()

    expect(loop.row().state).toBe('completed')
    expect(loop.prompts).toHaveLength(2)
    expect(loop.prompts[0]?.prompt).not.toContain('It divides by zero.')
    expect(loop.prompts[1]?.prompt).toContain('It divides by zero.')
    expect(critic.run).toHaveBeenCalledTimes(2)
    expect(loop.services.reviews.reviews('loop-1').map(({ result }) => result)).toEqual([
      'objected',
      'clear'
    ])
    // the round files its own answer, and no check is run or stored for it
    const seen = loop.store
      .listObservations('loop-1')
      .map(({ signalId, value }) => [signalId, value.kind])
    expect(seen).toEqual([
      ['tests', 'pass'],
      [CRITIC_SIGNAL_ID, 'fail'],
      ['tests', 'pass'],
      [CRITIC_SIGNAL_ID, 'pass']
    ])
    expect(loop.tools.runCheck).toHaveBeenCalledTimes(2)
  })

  it('ends at the first review that finds nothing', async () => {
    const { loop } = reviewedLoop([CLEAR])
    await loop.run()
    expect(loop.row().state).toBe('completed')
    expect(loop.prompts).toHaveLength(1)
  })

  it('waits for a person once the critic used up its rounds, and takes no step of a plan', async () => {
    const { loop } = reviewedLoop([{ objections: [OBJECTION] }, CLEAR, CLEAR])
    loop.store.updateLoop('loop-1', {
      config: { ...loop.row().config, agents: { ...PLAN, exploration: 'new-approach' } }
    })
    await loop.run()
    expect(loop.row()).toMatchObject({ state: 'paused', pauseDetail: CRITIC_ROUNDS_USED })
    expect(loop.services.agents.changes('loop-1')).toEqual([])
  })

  it('files nothing when a stop cuts the review short', async () => {
    const { loop, critic } = reviewedLoop([])
    critic.run.mockImplementation(async () => {
      loop.driver.requestStop('now')
      return { ok: false, error: 'killed' }
    })
    await loop.run()
    expect(loop.row().state).toBe('stopped')
    expect(loop.services.reviews.reviews('loop-1')).toEqual([])
    expect(loop.store.listObservations('loop-1').map(({ signalId }) => signalId)).toEqual(['tests'])
  })

  it('reviews a version again when files changed under the critic', async () => {
    const { loop, critic } = reviewedLoop([CLEAR, CLEAR])
    let extra = ''
    loop.tools.snapshotTree.mockImplementation(async () => ({
      treeId: `tree-${loop.prompts.length}${extra}`,
      headSha: 'head'
    }))
    const answer = critic.run.getMockImplementation()
    critic.run.mockImplementationOnce(async (request) => {
      extra = '-edited'
      return answer?.(request) ?? { ok: false, error: 'no answer' }
    })
    await loop.run()
    expect(loop.row().state).toBe('completed')
    expect(loop.services.reviews.reviews('loop-1').map(({ result }) => result)).toEqual([
      'unknown',
      'clear'
    ])
    expect(loop.prompts).toHaveLength(1)
  })

  it('asks no more than twice when the critic cannot answer', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { loop, critic } = reviewedLoop([null, null, CLEAR])
    await loop.run()
    expect(critic.run).toHaveBeenCalledTimes(2)
    expect(loop.row()).toMatchObject({ state: 'paused', pauseReason: 'measurement-unavailable' })
    // only a person's resume starts the count again
    await resume(loop)
    expect(critic.run).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })
})
