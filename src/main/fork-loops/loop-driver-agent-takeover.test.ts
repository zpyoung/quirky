import { afterEach, describe, expect, it } from 'vitest'
import type { LoopAgentPlan } from '../../shared/fork-loops/loop-agent-plan'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { replaceAgent, TO_SECOND } from './loop-agent-change.test-support'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { adaptiveLoop, budgetOf, scriptTurns } from './loop-budget.test-support'
import { closeHarnessDatabases, PASS } from './loop-driver.test-support'
import {
  createPlannedLoop,
  editConfig,
  launchedAgents,
  resume,
  type PlannedLoop
} from './loop-planned-driver.test-support'
import { scriptedAssessor } from './loop-rubric.test-support'

afterEach(closeHarnessDatabases)

const HOUR_MS = 3_600_000
const STANDARD: Partial<LoopConfig> = {
  adaptive: undefined,
  done: { check: { command: 'pnpm test', timeoutSeconds: 60, runWhen: 'every-iteration' } }
}

const handles = (h: PlannedLoop): string[] => h.prompts.map(({ handle }) => handle)
const steps = (h: PlannedLoop): string[] =>
  h.services.agents.changes('loop-1').map(({ step, afterN }) => `${step} ${afterN}`)

describe('an agent that took over', () => {
  it('costs nothing before its first prompt, also after a restart', async () => {
    const config = { caps: { maxIterations: 1, maxCostUsd: 10 } }
    const before = createPlannedLoop({ config })
    scriptTurns(before, [{ costUsd: 0.5 }])
    await before.run()
    await replaceAgent(before, TO_SECOND, 1)
    editConfig(before, { caps: { maxIterations: 3, maxCostUsd: 10 } })

    const h = createPlannedLoop({ config }, before)
    scriptTurns(h, [{ costUsd: 0.25 }, { costUsd: 0.25 }])
    const read = h.tools.readUsage.getMockImplementation()
    // an agent writes no session file before its first prompt
    h.tools.readUsage.mockImplementation(async () => (h.prompts.length > 0 && read ? read() : null))
    await resume(h)
    expect(h.row()).toMatchObject({ pauseReason: 'cap-iterations', iterationsCompleted: 3 })
    expect(budgetOf(h).costMicros.spent).toBe(1_000_000)
  })

  it.each<[string, Partial<LoopConfig>]>([
    ['its goal stayed', {}],
    ['it became a Standard loop', STANDARD]
  ])("doesn't leave the loop waiting for its usage limit when %s", async (_name, removed) => {
    const h = createPlannedLoop({
      config: { resumeAtLimitReset: true, caps: { maxIterations: 2 } }
    })
    await replaceAgent(h, TO_SECOND, 0)
    const resetsAt = h.state.clock + 5 * HOUR_MS
    Object.assign(h.tools, {
      readUsageLimit: (agent: string) =>
        agent === 'codex' && h.state.clock < resetsAt ? { provider: 'codex', resetsAt } : null
    })
    h.steps.push(() => {
      editConfig(h, { ...removed, agents: undefined })
      return { kind: 'settled', settledAt: h.state.clock }
    })
    await h.run()
    expect(launchedAgents(h).at(-1)).toBe('claude')
    expect(h.prompts.length).toBeGreaterThan(1)
    expect(h.state.clock).toBeLessThan(resetsAt - 4 * HOUR_MS)
  })

  it.each([undefined, 'continue', 'adaptive'] as const)(
    'is not started twice because the turn before it crashed (handoff: %s)',
    async (policy) => {
      const h = createPlannedLoop({
        config: {
          caps: { maxIterations: 1 },
          ...(policy ? { handoff: { version: 1, policy } } : {})
        }
      })
      await replaceAgent(h, TO_SECOND, 0)
      h.steps.push(() => {
        editConfig(h, { agents: undefined })
        return { kind: 'crashed', exitCode: 1 }
      })
      await h.run()
      expect(handles(h)).toEqual(['term-1', 'term-2'])
      expect(h.state.launches).toBe(2)
    }
  )
})

describe('a step against a stall', () => {
  it('is no reset where the handoff has already dropped the session', async () => {
    const h = createPlannedLoop({
      config: { handoff: { version: 1, policy: 'adaptive' }, caps: { maxIterations: 5 } }
    })
    await h.run()
    expect(steps(h)).toEqual(['new-approach 4'])
    expect(budgetOf(h).resets.used).toBe(0)
  })

  it('still answers advice that came while the loop was renamed', async () => {
    const run = async (rename: boolean): Promise<PlannedLoop> => {
      const h = createPlannedLoop({
        config: {
          noProgress: false,
          referee: { version: 1, mode: 'act' },
          handoff: { version: 1, policy: 'adaptive' },
          budget: { maxResets: 0 },
          agents: { ...TWO_AGENTS, exploration: 'new-approach', pool: [] }
        }
      })
      const { director } = h.services
      const decide = director.afterDecision.bind(director)
      let isDue = rename
      director.afterDecision = (args) =>
        decide({
          ...args,
          stands: () => {
            if (isDue && args.action.kind === 'pause') {
              isDue = false
              h.state.clock += 1
              h.store.updateLoop('loop-1', { name: 'Renamed' })
            }
            return args.stands()
          }
        })
      await h.run()
      return h
    }
    const renamed = await run(true)
    expect(renamed.row()).toMatchObject({ name: 'Renamed', pauseDetail: 'approaches-tried' })
    expect(steps(renamed)).toEqual(steps(await run(false)))
  })
})

describe('a critic that objects while a person pauses', () => {
  it('leaves the agent a try at the finding in a folder nobody can compare', async () => {
    const agents: LoopAgentPlan = {
      version: 1,
      exploration: 'keep-going',
      pool: [],
      maxChanges: 4,
      critic: {
        agent: 'claude',
        model: 'opus',
        artifacts: [{ id: 'tests', kind: 'test-report' }],
        maxRounds: 2
      }
    }
    const objection = {
      objections: [
        {
          claim: 'It divides by zero.',
          requirement: 'an empty list has a mean of 0',
          artifact: 'tests',
          quote: 'Check tests passed.'
        }
      ]
    }
    const critic = scriptedAssessor([objection, objection, null, null])
    const h = createPlannedLoop({
      workspace: 'folder',
      actsOnPlans: { critic },
      checks: Array(6).fill(PASS),
      config: { ...adaptiveLoop({ agents }) }
    })
    const answer = critic.run.getMockImplementation()
    critic.run.mockImplementationOnce(async (request) => {
      h.driver.requestPause()
      return answer?.(request) ?? { ok: false, error: 'no answer' }
    })
    await h.run()
    expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'user' })

    await resume(h)
    expect(h.prompts[1]?.prompt).toContain('It divides by zero.')
  })
})
