import { describe, expect, it } from 'vitest'
import {
  ineligibleReasonsFrom,
  ineligibleText,
  memberModelProblem,
  poolMemberEligibility,
  type AgentHostFacts
} from './loop-agent-eligibility'

const NOW = 1_000_000
const READY: AgentHostFacts = {
  installed: true,
  isEnabled: true,
  modelProblem: null,
  isModelConfirmed: false,
  permission: 'ask',
  measuresCost: true,
  usageLimit: null,
  failedToStart: false
}

function eligibility(
  facts: Partial<AgentHostFacts>,
  options: { model?: string; hasCostCap?: boolean; id?: string } = {}
) {
  return poolMemberEligibility({
    member: {
      id: options.id ?? 'codex',
      agent: 'codex',
      permissionMode: 'ask',
      ...(options.model ? { model: options.model } : {})
    },
    main: { agent: 'claude', permission: 'ask' },
    hasCostCap: options.hasCostCap ?? false,
    facts: { ...READY, ...facts },
    now: NOW
  })
}

describe('poolMemberEligibility', () => {
  it.each<[string, Partial<AgentHostFacts>, string]>([
    ['a missing CLI', { installed: false }, 'not-installed'],
    ['a host that could not look', { installed: null }, 'install-unknown'],
    ['an agent turned off', { isEnabled: false }, 'turned-off'],
    ['a refused model', { modelProblem: 'model-not-accepted' }, 'model-not-accepted'],
    ['more access', { permission: 'full-access' }, 'more-permissions'],
    ['a limit without an end', { usageLimit: { resetsAt: null } }, 'usage-limit'],
    ['a limit that still runs', { usageLimit: { resetsAt: NOW + 1 } }, 'usage-limit'],
    ['a failed start', { failedToStart: true }, 'failed-to-start']
  ])('refuses %s', (_name, facts, reason) => {
    expect(eligibility(facts)).toEqual({ eligible: false, reasons: [reason] })
  })

  it('lists every reason, so a person can fix them in one go', () => {
    const facts: Partial<AgentHostFacts> = {
      installed: false,
      isEnabled: false,
      permission: 'full-access',
      measuresCost: false,
      failedToStart: true
    }
    expect(eligibility(facts, { hasCostCap: true })).toEqual({
      eligible: false,
      reasons: [
        'not-installed',
        'turned-off',
        'more-permissions',
        'cost-unmeasured',
        'failed-to-start'
      ]
    })
  })

  it('reads the reasons back from what a host wrote, and none from any other text', () => {
    const refused = eligibility({ installed: false, failedToStart: true })
    expect(ineligibleReasonsFrom(ineligibleText(refused) ?? '')).toEqual([
      'not-installed',
      'failed-to-start'
    ])
    expect(ineligibleReasonsFrom('it is turned off in Settings; spawn failed')).toBeNull()
  })

  it('needs a measured cost only under a cost cap', () => {
    expect(eligibility({ measuresCost: false }).eligible).toBe(true)
    expect(eligibility({ measuresCost: false }, { hasCostCap: true }).eligible).toBe(false)
  })

  it('takes a member back once its usage limit has reset', () => {
    expect(eligibility({ usageLimit: { resetsAt: NOW } }).eligible).toBe(true)
  })

  it('says a model is untested until a turn with it settled', () => {
    const notes = (facts: Partial<AgentHostFacts>, model?: string) => {
      const answer = eligibility(facts, model === undefined ? {} : { model })
      return answer.eligible ? answer.notes : null
    }
    expect(notes({}, 'gpt-5')).toEqual(['model-not-confirmed'])
    expect(notes({ isModelConfirmed: true }, 'gpt-5')).toEqual([])
    expect(notes({})).toEqual([])
  })

  it('never calls the chosen agent more privileged than itself', () => {
    expect(eligibility({ permission: 'full-access' }, { id: 'main' }).eligible).toBe(true)
  })
})

describe('memberModelProblem', () => {
  const host = { openCodeModelLaunchSupported: false }

  it('tells a refused model from a refused effort', () => {
    expect(memberModelProblem({ agent: 'aider', model: 'gpt-5' }, host)).toBe('model-not-accepted')
    expect(memberModelProblem({ agent: 'claude', model: 'opus', effort: 'nonsense' }, host)).toBe(
      'effort-not-accepted'
    )
    expect(memberModelProblem({ agent: 'claude', model: 'opus' }, host)).toBeNull()
    expect(memberModelProblem({ agent: 'aider' }, host)).toBeNull()
  })
})
