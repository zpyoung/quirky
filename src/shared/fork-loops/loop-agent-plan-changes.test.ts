import { describe, expect, it } from 'vitest'
import type { LoopAgentPlan } from './loop-agent-plan'
import { agentPlanRelaxations } from './loop-agent-plan-changes'

const PLAN: LoopAgentPlan = {
  version: 1,
  exploration: 'new-approach',
  pool: [{ id: 'codex', agent: 'codex', permissionMode: 'ask' }],
  maxChanges: 4,
  critic: {
    agent: 'claude',
    model: 'opus',
    artifacts: [{ id: 'diff', kind: 'diff' }],
    maxRounds: 3
  }
}
const { critic: CRITIC, ...WITHOUT_CRITIC } = PLAN

describe('agentPlanRelaxations', () => {
  it.each<[string, Partial<LoopAgentPlan>, string]>([
    [
      'a new agent',
      { pool: [...PLAN.pool, { id: 'spare', agent: 'gemini' }] },
      'let another agent work on the loop: spare (gemini)'
    ],
    [
      'more access for an agent',
      { pool: [{ id: 'codex', agent: 'codex', permissionMode: 'full-access' }] },
      'changed how agent codex is started'
    ],
    ['a higher level', { exploration: 'other-agents' }, 'let a stalled loop also try other agents'],
    ['turns', { rotateEvery: 2 }, 'let agents take turns every 2 iterations'],
    ['more changes', { maxChanges: 9 }, 'raised the limit on changes from 4 to 9'],
    [
      'another judge',
      { critic: CRITIC && { ...CRITIC, model: 'haiku' } },
      'changed the critic or what it reads'
    ],
    [
      'more rounds',
      { critic: CRITIC && { ...CRITIC, maxRounds: 5 } },
      "raised the critic's rounds from 3 to 5"
    ]
  ])('lists %s', (_name, change, line) => {
    expect(agentPlanRelaxations(PLAN, { ...PLAN, ...change })).toEqual([line])
  })

  it('lists a dropped critic, also when the whole plan goes', () => {
    expect(agentPlanRelaxations(PLAN, WITHOUT_CRITIC)).toEqual(['removed the critic'])
    expect(agentPlanRelaxations(PLAN, undefined)).toEqual(['removed the critic'])
  })

  it('lists nothing for a tighter plan or a first critic', () => {
    const tighter: LoopAgentPlan = { ...PLAN, exploration: 'keep-going', pool: [], maxChanges: 1 }
    expect(agentPlanRelaxations(PLAN, tighter)).toEqual([])
    expect(agentPlanRelaxations(undefined, { ...tighter, critic: CRITIC })).toEqual([])
  })
})
