import { describe, expect, it } from 'vitest'
import type { PoolMemberEligibility } from './loop-agent-eligibility'
import { LoopAgentPlanSchema } from './loop-agent-plan'
import { describeNextStep } from './loop-next-step'

const READY: PoolMemberEligibility = { eligible: true, notes: [] }
const TURNED_OFF: PoolMemberEligibility = { eligible: false, reasons: ['turned-off'] }
const MEMBERS = ['main', 'a', 'b'].map((id) => ({ id, eligibility: READY }))
const MAIN_TRIED = (['reset', 'new-approach'] as const).map((step) => ({
  step,
  from: 'main',
  to: 'main',
  failed: false
}))

function next(
  plan: Record<string, unknown>,
  change: Partial<Parameters<typeof describeNextStep>[0]> = {}
) {
  return describeNextStep({
    plan: LoopAgentPlanSchema.parse({
      version: 1,
      exploration: 'keep-going',
      maxChanges: 4,
      ...plan
    }),
    sessionPolicy: 'continue',
    current: 'main',
    members: MEMBERS,
    changesUsed: 0,
    tried: [],
    iterationsLeft: null,
    resetsLeft: null,
    settledWithoutGain: 0,
    settledSinceRotation: 0,
    ...change
  })
}

describe('describeNextStep', () => {
  it('names the agent a fixed rotation turns to, and when', () => {
    const members = MEMBERS.map((member) =>
      member.id === 'a' ? { ...member, eligibility: TURNED_OFF } : member
    )
    expect(next({ rotateEvery: 3 }, { members, settledSinceRotation: 1 })).toEqual({
      kind: 'scheduled',
      step: 'rotate',
      to: 'b',
      afterIterations: 2
    })
  })

  it('says what happens if progress stalls, not what happens anyway', () => {
    const plan = { exploration: 'other-agents' }
    expect(next(plan, { settledWithoutGain: 1 })).toEqual({
      kind: 'if-stalled',
      step: 'reset',
      to: 'main',
      afterIterations: 2
    })
    expect(next(plan, { tried: MAIN_TRIED })).toMatchObject({ step: 'rotate', to: 'a' })
  })

  it('counts the iterations a stall still takes before it promises another agent', () => {
    const state = { tried: MAIN_TRIED, settledWithoutGain: 1 }
    const plan = { exploration: 'other-agents' }
    expect(next(plan, { ...state, iterationsLeft: 5 })).toMatchObject({ step: 'rotate' })
    expect(next(plan, { ...state, iterationsLeft: 4 })).toEqual({
      kind: 'pause',
      cause: 'if-stalled',
      detail: 'approaches-tried',
      afterIterations: 2
    })
  })

  it('warns that a rotation is over instead of naming an agent that will not come', () => {
    expect(next({ rotateEvery: 3 }, { changesUsed: 4 })).toEqual({
      kind: 'rotation-ended',
      reason: 'changes-used-up'
    })
  })

  it('announces the review when nothing else is planned', () => {
    const critic = {
      agent: 'claude',
      model: 'opus',
      artifacts: [{ id: 'diff', kind: 'diff' }],
      maxRounds: 3
    }
    expect(next({ critic })).toEqual({ kind: 'review' })
    expect(next({})).toBeNull()
  })
})
