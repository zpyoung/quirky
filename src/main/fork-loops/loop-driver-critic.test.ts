import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LoopAgentPlan, LoopCritic } from '../../shared/fork-loops/loop-agent-plan'
import { CRITIC_ROUNDS_USED, CRITIC_SIGNAL_ID } from '../../shared/fork-loops/loop-critic-hold'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { createWorkspace, removeCheckpointDirectories } from './loop-checkpoint.test-support'
import { diffSnapshots, snapshotWorkingTree } from './loop-diff'
import { closeHarnessDatabases, PASS } from './loop-driver.test-support'
import { createLocalLoopFilesystem } from './loop-notes-file'
import { createPlannedLoop, resume, type PlannedLoop } from './loop-planned-driver.test-support'
import { scriptedAssessor } from './loop-rubric.test-support'

afterEach(() => {
  closeHarnessDatabases()
  removeCheckpointDirectories()
})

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

  it('counts a finding it closed as progress in the advice and the handoff alike', async () => {
    const second = { ...OBJECTION, claim: 'It skips the last entry.', quote: 'run 2 passed' }
    const { loop } = reviewedLoop([
      { objections: [OBJECTION] },
      { ...FIXED, objections: [second] },
      { objections: [], earlier: [{ ...FIXED.earlier[0], finding: 'r2-1', quote: 'run 3 passed' }] }
    ])
    const { config } = loop.row()
    loop.store.updateLoop('loop-1', {
      config: {
        ...config,
        agents: { ...PLAN, critic: { ...CRITIC, maxRounds: 3 } },
        sessionPolicy: 'continue',
        handoff: { version: 1, policy: 'adaptive' },
        referee: { version: 1, mode: 'advise' }
      }
    })
    const seen: string[][] = []
    if (loop.deps.referee) {
      loop.deps.referee.provider = async ({ input }) => {
        seen.push(input.attempts.map(({ progress }) => progress))
        return { recommendation: null, costUsd: 0 }
      }
    }
    await loop.run()

    expect(loop.row().state).toBe('completed')
    expect(seen.at(-1)).toEqual(['none', 'gain'])
    expect(
      loop.deps.handoffs.records.list('loop-1').map(({ manifest }) => manifest.policy.reason)
    ).toEqual(['first_attempt', 'making_progress', 'making_progress'])
  })

  it('ends only after the files it objected to were really corrected', async () => {
    const { root, read, write } = createWorkspace('git', { 'mean.ts': 'return 0\n' })
    const inDiff = { artifact: 'diff', quote: 'return total / count' }
    const { loop, critic } = reviewedLoop([
      { objections: [{ ...OBJECTION, ...inDiff }] },
      {
        objections: [],
        earlier: [
          {
            finding: 'r1-1',
            state: 'fixed',
            artifact: 'diff',
            quote: 'return count === 0 ? 0 : total / count'
          }
        ]
      }
    ])
    loop.store.updateLoop('loop-1', {
      config: {
        ...loop.row().config,
        agents: { ...PLAN, critic: { ...CRITIC, artifacts: [{ id: 'diff', kind: 'diff' }] } }
      }
    })
    Object.assign(loop.tools, { snapshotTree: snapshotWorkingTree, diffTrees: diffSnapshots })
    // the check says the same both times, so nothing but the files can satisfy the critic
    loop.tools.runCheck.mockImplementation(async () => PASS)
    loop.deps.targets = async () => ({
      executionHostId: 'local',
      check: { type: 'local', cwd: root },
      workspace: {
        kind: 'git',
        workspacePath: root,
        fs: createLocalLoopFilesystem(),
        runGit: (args, options) =>
          gitExecFileAsync(args, {
            cwd: root,
            ...(options?.env ? { env: { ...process.env, ...options.env } } : {})
          })
      }
    })
    loop.steps.push(
      () => {
        write('mean.ts', 'return total / count\n')
        return { kind: 'settled', settledAt: loop.state.clock }
      },
      () => {
        if (loop.prompts.at(-1)?.prompt.includes(OBJECTION.claim)) {
          write('mean.ts', 'return count === 0 ? 0 : total / count\n')
        }
        return { kind: 'settled', settledAt: loop.state.clock }
      }
    )
    await loop.run()

    expect(loop.row().state).toBe('completed')
    expect(loop.prompts).toHaveLength(2)
    expect(read('mean.ts')).toBe('return count === 0 ? 0 : total / count\n')
    expect(critic.prompts.map((prompt) => prompt.includes('+return count === 0'))).toEqual([
      false,
      true
    ])
    expect(loop.services.reviews.findings('loop-1')).toMatchObject([
      { closed: { by: { review: 2 } } }
    ])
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
