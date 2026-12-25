import { afterEach, describe, expect, it } from 'vitest'
import type { LoopAgentPlan } from '../../shared/fork-loops/loop-agent-plan'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import { removeChangeWorlds } from './loop-agent-change.test-support'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { createLoopAgentServices } from './loop-agent-services'
import { createPlanWorld } from './loop-agent-standing.test-support'
import { assertLoopJudgeable, assertLoopSupported } from './loop-config-support'
import { CRITIC } from './loop-critic-round.test-support'

afterEach(removeChangeWorlds)

function checking({ actsOnPlans = true } = {}) {
  const { row, host, attempts } = createPlanWorld()
  const agentServices = createLoopAgentServices({
    database: host.database,
    loops: host.loops,
    attempts,
    recorder: { report: () => ({ version: 1, attempts: [], omitted: 0, findings: [] }) },
    ledger: host.ledger,
    sources: {
      settings: () => {
        throw new Error('not asked here')
      },
      detectInstalled: async () => [],
      acceptsOpenCodeModel: async () => false,
      readUsageLimit: () => null
    }
  })
  const { config } = row()
  return {
    config,
    support: (after: LoopConfig, stored?: LoopConfig) => () =>
      assertLoopSupported(
        { agent: 'claude', config: after, workspaceKind: 'git' },
        { driverDeps: actsOnPlans ? { agentServices } : {}, runtime: {} },
        stored
      )
  }
}

describe('an agent plan', () => {
  it('is only taken by a host that acts on it, but does not block other edits elsewhere', () => {
    const { config, support } = checking({ actsOnPlans: false })
    expect(support(config)).toThrow("can't change approach")
    expect(support({ ...config, caps: { maxIterations: 3 } }, config)).not.toThrow()
    expect(checking().support(config)).not.toThrow()
  })

  it('is refused when another setting makes it pointless, whichever was changed last', () => {
    const { config, support } = checking()
    expect(support({ ...config, noProgress: false }, config)).toThrow('Pause when progress stalls')
    const plan: LoopAgentPlan = { ...TWO_AGENTS, pool: [] }
    expect(support({ ...config, agents: plan }, config)).toThrow('Add at least one other agent')
    // a problem from before stays the person's to fix, and must not hold up anything else
    const broken = { ...config, noProgress: false }
    expect(support({ ...broken, caps: { maxIterations: 3 } }, broken)).not.toThrow()
  })

  it('needs the CLI its critic runs in', () => {
    const { config } = checking()
    const withCritic = { ...config, agents: { ...TWO_AGENTS, critic: CRITIC } }
    const judge = (installed: boolean, checked: LoopConfig) => () =>
      assertLoopJudgeable({ agent: 'codex', config: checked }, () => installed)
    expect(judge(false, withCritic)).toThrow('No evaluator CLI is installed for claude')
    expect(judge(true, withCritic)).not.toThrow()
    expect(judge(false, config)).not.toThrow()
  })
})
