import { describe, expect, it } from 'vitest'
import type { WorkstreamAvatarRules } from '../avatar/avatar-rules'
import type { AvatarRule } from '../avatar/avatar-types'
import type {
  Decision,
  DecisionSettlement,
  StandingRule,
  WorkstreamLiaison
} from './workstream-decision-types'
import {
  decisionsInBatch,
  liaisonRouting,
  nextDecisionNumber,
  precedentAllows
} from './workstream-decision-rules'
import type { Workstream } from './workstream-types'

const NOW = '2026-12-03T00:00:00.000Z'

function settlement(by: 'user' | 'liaison'): DecisionSettlement {
  return { by, optionId: 'a', text: null, precedentId: null, reopened: false, at: NOW }
}

function decision(overrides: Partial<Decision> = {}): Decision {
  return {
    id: 'dec_1',
    number: 1,
    question: 'Which approach?',
    options: [{ id: 'a', label: 'A' }],
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
    state: 'awaiting-liaison',
    askId: null,
    batchId: null,
    sentAt: null,
    settlement: null,
    history: [],
    retired: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides
  }
}

function rule(overrides: Partial<StandingRule> = {}): StandingRule {
  return {
    id: 'rule_1',
    text: 'Prefer small PRs',
    createdBy: 'user',
    fromDecisionId: null,
    createdAt: NOW,
    removedAt: null,
    ...overrides
  }
}

function liaison(state: WorkstreamLiaison['state']): WorkstreamLiaison {
  return {
    agent: 'claude',
    model: null,
    agentSessionId: 's2',
    providerSessionId: null,
    runId: 'run2',
    state,
    restarts: []
  }
}

function record(overrides: Partial<Workstream> = {}): Workstream {
  return {
    id: 'ws_1',
    schemaVersion: 1,
    name: 'Checkout tax',
    slug: 'checkout-tax',
    ownerHostId: 'h1',
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    tracker: null,
    branchBase: 'you/checkout-tax',
    settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: true },
    home: { hostId: 'h1', workspaceKey: 'folder:f1', folderPath: '/tmp/ws' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 's1',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run1',
    members: [],
    todos: [],
    activity: [],
    liaison: liaison('running'),
    decisions: [],
    rules: [],
    ...overrides
  }
}

describe('precedentAllows', () => {
  const target = decision({ id: 'dec_target', number: 9 })

  it('allows a user-settled decision in the same record', () => {
    const prior = decision({ id: 'dec_prior', state: 'settled', settlement: settlement('user') })
    expect(precedentAllows(record({ decisions: [prior, target] }), target, 'dec_prior')).toBe(true)
  })

  it('refuses a liaison-settled decision', () => {
    const prior = decision({ id: 'dec_prior', state: 'settled', settlement: settlement('liaison') })
    expect(precedentAllows(record({ decisions: [prior, target] }), target, 'dec_prior')).toBe(false)
  })

  it('refuses a retired decision', () => {
    const prior = decision({
      id: 'dec_prior',
      state: 'settled',
      settlement: settlement('user'),
      retired: true
    })
    expect(precedentAllows(record({ decisions: [prior, target] }), target, 'dec_prior')).toBe(false)
  })

  it('refuses a decision that carries a floor', () => {
    const prior = decision({
      id: 'dec_prior',
      state: 'settled',
      settlement: settlement('user'),
      floor: 'scope-change'
    })
    expect(precedentAllows(record({ decisions: [prior, target] }), target, 'dec_prior')).toBe(false)
  })

  it('refuses an unsettled decision', () => {
    const prior = decision({ id: 'dec_prior', state: 'waiting-on-you' })
    expect(precedentAllows(record({ decisions: [prior, target] }), target, 'dec_prior')).toBe(false)
  })

  it('refuses an unknown id and an id from another record', () => {
    const otherRecordDecision = decision({
      id: 'dec_other',
      state: 'settled',
      settlement: settlement('user')
    })
    const other = record({ id: 'ws_2', decisions: [otherRecordDecision] })
    const current = record({ decisions: [target] })
    expect(other.decisions).toHaveLength(1)
    expect(precedentAllows(current, target, 'dec_other')).toBe(false)
    expect(precedentAllows(current, target, 'dec_missing')).toBe(false)
  })

  it('allows an active rule and refuses a removed one', () => {
    const current = record({
      decisions: [target],
      rules: [rule(), rule({ id: 'rule_2', removedAt: NOW })]
    })
    expect(precedentAllows(current, target, 'rule_1')).toBe(true)
    expect(precedentAllows(current, target, 'rule_2')).toBe(false)
  })

  it('refuses a decision citing itself', () => {
    const self = decision({ id: 'dec_self', state: 'settled', settlement: settlement('user') })
    expect(precedentAllows(record({ decisions: [self] }), self, 'dec_self')).toBe(false)
  })

  it('reads a record without ledger fields as having no precedent', () => {
    const bare = record({ decisions: undefined, rules: undefined })
    expect(precedentAllows(bare, target, 'rule_1')).toBe(false)
  })
})

describe('precedentAllows with avatar rules', () => {
  const target = decision({ id: 'dec_target' })

  function avatarRule(overrides: Partial<AvatarRule> = {}): AvatarRule {
    return {
      id: 'arule_1',
      text: 'Prefer the smaller migration',
      kind: 'judgment',
      action: null,
      scope: { kind: 'repo', id: 'repo_1' },
      coversKinds: ['workstream-decision'],
      state: 'active',
      createdBy: 'avatar',
      createdAt: 1,
      confirmedAt: 2,
      removedAt: null,
      ...overrides
    }
  }

  function cites(candidate: AvatarRule): boolean {
    const avatar: WorkstreamAvatarRules = {
      rules: [candidate],
      context: { workstreamId: 'ws_1', repoId: 'repo_1', projectId: 'proj_1' }
    }
    return precedentAllows(record({ decisions: [target] }), target, candidate.id, avatar)
  }

  it('allows a confirmed rule scoped to the workstream, its repo, its project or global', () => {
    expect(cites(avatarRule({ scope: { kind: 'workstream', id: 'ws_1' } }))).toBe(true)
    expect(cites(avatarRule())).toBe(true)
    expect(cites(avatarRule({ scope: { kind: 'project', id: 'proj_1' } }))).toBe(true)
    expect(cites(avatarRule({ scope: { kind: 'global', id: null } }))).toBe(true)
    expect(
      cites(avatarRule({ kind: 'action', action: { verb: 'worktree.rm', effect: 'allow' } }))
    ).toBe(true)
  })

  it('refuses a rule you never confirmed, a narrowing rule, an out-of-scope rule and a removed one', () => {
    expect(cites(avatarRule({ confirmedAt: null, state: 'proposed' }))).toBe(false)
    expect(cites(avatarRule({ confirmedAt: null }))).toBe(false)
    expect(
      cites(avatarRule({ kind: 'action', action: { verb: 'worktree.rm', effect: 'refuse' } }))
    ).toBe(false)
    expect(
      cites(
        avatarRule({ kind: 'action', action: { verb: 'worktree.rm', effect: 'addIrreversible' } })
      )
    ).toBe(false)
    expect(cites(avatarRule({ scope: { kind: 'repo', id: 'repo_2' } }))).toBe(false)
    expect(cites(avatarRule({ scope: { kind: 'workstream', id: 'ws_2' } }))).toBe(false)
    expect(cites(avatarRule({ state: 'removed', removedAt: 3 }))).toBe(false)
  })

  it('takes a rule you made as confirmed', () => {
    expect(cites(avatarRule({ createdBy: 'user', confirmedAt: null }))).toBe(true)
  })

  it('refuses an avatar rule id when the caller passes no avatar rules', () => {
    expect(precedentAllows(record({ decisions: [target] }), target, 'arule_1')).toBe(false)
  })
})

describe('nextDecisionNumber', () => {
  it('starts at 1 when there are no decisions', () => {
    expect(nextDecisionNumber(record())).toBe(1)
  })

  it('continues after the highest number and never reuses a gap', () => {
    const decisions = [1, 2, 5].map((number) => decision({ id: `dec_${number}`, number }))
    expect(nextDecisionNumber(record({ decisions }))).toBe(6)
  })
})

describe('decisionsInBatch', () => {
  it('returns only the decisions stamped with the batch id', () => {
    const decisions = [
      decision({ id: 'dec_1', batchId: 'b1' }),
      decision({ id: 'dec_2', batchId: 'b2' }),
      decision({ id: 'dec_3', batchId: 'b1' })
    ]
    expect(decisionsInBatch(record({ decisions }), 'b1').map((d) => d.id)).toEqual([
      'dec_1',
      'dec_3'
    ])
  })
})

describe('liaisonRouting', () => {
  it('routes to the liaison when it is enabled and running', () => {
    expect(liaisonRouting(record())).toBe('liaison')
  })

  it('routes to the liaison while it is starting or restarting', () => {
    expect(liaisonRouting(record({ liaison: liaison('starting') }))).toBe('liaison')
    expect(liaisonRouting(record({ liaison: liaison('restarting') }))).toBe('liaison')
  })

  it('falls back when the liaison is stopped', () => {
    expect(liaisonRouting(record({ liaison: liaison('stopped') }))).toBe('fallback')
  })

  it('falls back when the liaison is disabled', () => {
    const disabled = record({
      settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: false }
    })
    expect(liaisonRouting(disabled)).toBe('fallback')
  })

  it('falls back when there is no liaison', () => {
    expect(liaisonRouting(record({ liaison: null }))).toBe('fallback')
  })
})
