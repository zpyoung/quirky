import { describe, expect, it } from 'vitest'
import {
  actionRuleVerdict,
  effectiveActionRule,
  floorLiftingRule,
  newAvatarRuleState,
  ruleCoversItem,
  ruleIsNarrowing,
  questionAnswerRefusal,
  ruleLimitSuffix,
  ruleProposalSuffix,
  ruleRemovalOutcome,
  settleAllowed,
  settleableKinds,
  type AvatarRuleContext
} from './avatar-rules'
import type { AvatarRuleCondition } from './avatar-floor-lifting'
import type {
  ActionRuleEffect,
  ActionRuleSpec,
  AvatarRule,
  InboxItem,
  InboxItemKind,
  RuleScope
} from './avatar-types'

const NOW = 1_800_000_000_000
const PAYMENTS: AvatarRuleContext = {
  workstreamId: 'ws_pay',
  repoId: 'acme/payments',
  projectId: 'acme'
}

function rule(overrides: Partial<AvatarRule> = {}): AvatarRule {
  return {
    id: 'arule_1',
    text: 'a rule',
    kind: 'judgment',
    action: null,
    scope: { kind: 'global', id: null },
    coversKinds: null,
    state: 'active',
    createdBy: 'user',
    createdAt: NOW,
    confirmedAt: NOW,
    removedAt: null,
    ...overrides
  }
}

function actionRule(
  id: string,
  verb: string,
  effect: ActionRuleEffect,
  scope: RuleScope
): AvatarRule {
  return rule({ id, kind: 'action', action: { verb, effect }, scope })
}

function heldLoopCap(kind: InboxItemKind = 'loop-cap'): InboxItem {
  return {
    id: 'itm_1',
    hostId: 'host-a',
    remoteItemId: null,
    kind,
    source: { kind: 'loop', id: 'loop-1', repoId: 'acme/payments', workstreamId: 'ws_pay' },
    originalText: 'Loop hit its iteration cap',
    summary: null,
    floor: null,
    blocked: true,
    informational: false,
    holdKey: 'loop:loop-1:cap-reached',
    directNotice: { channel: 'native', request: { title: 't', body: 'b', notificationId: 'n' } },
    deadlineAt: NOW + 300_000,
    state: 'held',
    batchId: null,
    settledBy: null,
    createdAt: NOW,
    updatedAt: NOW
  }
}

describe('effectiveActionRule', () => {
  it('picks the most specific scope: workstream, then repo, then project, then global', () => {
    const rules = [
      actionRule('global-refuse', 'loops:create', 'refuse', { kind: 'global', id: null }),
      actionRule('project-allow', 'loops:create', 'allow', { kind: 'project', id: 'acme' }),
      actionRule('repo-refuse', 'loops:create', 'refuse', { kind: 'repo', id: 'acme/payments' }),
      actionRule('ws-allow', 'loops:create', 'allow', { kind: 'workstream', id: 'ws_pay' })
    ]

    expect(effectiveActionRule(rules, 'loops:create', PAYMENTS)?.id).toBe('ws-allow')
    expect(
      effectiveActionRule(rules, 'loops:create', { ...PAYMENTS, workstreamId: 'ws_other' })?.id
    ).toBe('repo-refuse')
    expect(
      effectiveActionRule(rules, 'loops:create', {
        workstreamId: null,
        repoId: 'acme/web',
        projectId: 'acme'
      })?.id
    ).toBe('project-allow')
  })

  it('lets refuse beat allow at equal scope, whichever comes first', () => {
    const scope: RuleScope = { kind: 'repo', id: 'acme/payments' }
    const allow = actionRule('allow', 'worktree.rm', 'allow', scope)
    const refuse = actionRule('refuse', 'worktree.rm', 'refuse', scope)

    expect(effectiveActionRule([allow, refuse], 'worktree.rm', PAYMENTS)?.id).toBe('refuse')
    expect(effectiveActionRule([refuse, allow], 'worktree.rm', PAYMENTS)?.id).toBe('refuse')
  })
})

describe('actionRuleVerdict for merges (SC-7)', () => {
  it('refuses a merge when no allow rule applies', () => {
    expect(actionRuleVerdict([], 'hostedReview.merge', PAYMENTS)).toEqual({
      kind: 'merge-not-allowed'
    })
  })

  it('lets a narrower never-merge rule beat a broader merge-when-green rule', () => {
    const rules = [
      actionRule('merge-when-green', 'hostedReview.merge', 'allow', {
        kind: 'project',
        id: 'acme'
      }),
      actionRule('never-merge', 'hostedReview.merge', 'refuse', {
        kind: 'repo',
        id: 'acme/payments'
      })
    ]

    expect(actionRuleVerdict(rules, 'hostedReview.merge', PAYMENTS)).toEqual({
      kind: 'refused',
      ruleId: 'never-merge'
    })
    expect(
      actionRuleVerdict(rules, 'hostedReview.merge', {
        workstreamId: null,
        repoId: 'acme/web',
        projectId: 'acme'
      })
    ).toEqual({ kind: 'pass', ruleId: 'merge-when-green' })
  })

  it("doesn't let an unconfirmed allow rule authorize a merge", () => {
    const unconfirmed = rule({
      id: 'avatar-allow',
      kind: 'action',
      action: { verb: 'hostedReview.merge', effect: 'allow' },
      createdBy: 'avatar',
      confirmedAt: null
    })

    expect(actionRuleVerdict([unconfirmed], 'hostedReview.merge', PAYMENTS)).toEqual({
      kind: 'merge-not-allowed'
    })
  })
})

describe('newAvatarRuleState', () => {
  it('makes an avatar narrowing rule active at once, without confirming it', () => {
    for (const effect of ['refuse', 'addIrreversible'] as const) {
      expect(
        newAvatarRuleState(
          { kind: 'action', action: { verb: 'worktree.rm', effect } },
          'avatar',
          NOW
        )
      ).toEqual({ state: 'active', confirmedAt: null })
    }
  })

  it('keeps avatar judgment and allow rules proposed until you confirm them (SC-8)', () => {
    expect(newAvatarRuleState({ kind: 'judgment', action: null }, 'avatar', NOW)).toEqual({
      state: 'proposed',
      confirmedAt: null
    })
    expect(
      newAvatarRuleState(
        { kind: 'action', action: { verb: 'hostedReview.merge', effect: 'allow' } },
        'avatar',
        NOW
      )
    ).toEqual({ state: 'proposed', confirmedAt: null })
  })
})

describe('settleAllowed', () => {
  it('accepts only a confirmed rule, even when an unconfirmed one is active', () => {
    const restartLoops = rule({
      id: 'restart-loops',
      kind: 'judgment',
      createdBy: 'avatar',
      coversKinds: ['loop-cap']
    })

    expect(settleAllowed({ ...restartLoops, confirmedAt: null }, heldLoopCap())).toBe(false)
    expect(
      settleAllowed({ ...restartLoops, state: 'proposed', confirmedAt: null }, heldLoopCap())
    ).toBe(false)
    expect(settleAllowed({ ...restartLoops, confirmedAt: NOW }, heldLoopCap())).toBe(true)
  })

  it('never lets a narrowing rule authorize a settlement, even one you made', () => {
    const refuse = actionRule('refuse', 'loops:resume', 'refuse', { kind: 'global', id: null })

    expect(settleAllowed(refuse, heldLoopCap())).toBe(false)
  })

  it("lets a confirmed merge rule settle nothing, since no item kind's settle verb is a merge", () => {
    const mergeWhenGreen = actionRule('merge', 'hostedReview.merge', 'allow', {
      kind: 'global',
      id: null
    })

    expect(settleAllowed(mergeWhenGreen, heldLoopCap('ask'))).toBe(false)
    expect(settleAllowed(mergeWhenGreen, heldLoopCap('loop-cap'))).toBe(false)
    expect(settleAllowed(mergeWhenGreen, heldLoopCap('heimdall-escalation'))).toBe(false)
  })

  it('lets an allow rule settle only the kinds whose settle verb it names', () => {
    const resumeLoops = actionRule('resume', 'loops:resume', 'allow', { kind: 'global', id: null })

    expect(settleAllowed(resumeLoops, heldLoopCap('loop-cap'))).toBe(true)
    expect(settleAllowed(resumeLoops, heldLoopCap('loop-paused'))).toBe(true)
    expect(settleAllowed(resumeLoops, heldLoopCap('ask'))).toBe(false)
  })

  it('lets a judgment rule settle only the kinds it covers, and nothing when it records none', () => {
    const loopsOnly = rule({ coversKinds: ['loop-paused', 'loop-needs-you'] })

    expect(settleAllowed(loopsOnly, heldLoopCap('loop-paused'))).toBe(true)
    expect(settleAllowed(loopsOnly, heldLoopCap('loop-cap'))).toBe(false)
    expect(settleAllowed(loopsOnly, heldLoopCap('ask'))).toBe(false)
    expect(settleAllowed(rule({ coversKinds: null }), heldLoopCap('loop-paused'))).toBe(false)
  })
})

describe('ruleRemovalOutcome', () => {
  const narrowing = actionRule('never-merge', 'hostedReview.merge', 'refuse', {
    kind: 'repo',
    id: 'acme/payments'
  })

  it('refuses every removal during an inbox turn', () => {
    expect(ruleRemovalOutcome(narrowing, 'inbox')).toBe('refuse')
    expect(ruleRemovalOutcome(rule({ state: 'proposed' }), 'inbox')).toBe('refuse')
  })

  it('holds for you before removing an active narrowing action rule in your turn', () => {
    expect(ruleRemovalOutcome(narrowing, 'user')).toBe('hold')
    expect(
      ruleRemovalOutcome(
        actionRule('irreversible', 'worktree.create', 'addIrreversible', {
          kind: 'global',
          id: null
        }),
        'user'
      )
    ).toBe('hold')
  })

  it('removes proposed and judgment rules directly in your turn', () => {
    expect(ruleRemovalOutcome(rule({ kind: 'judgment' }), 'user')).toBe('remove')
    expect(
      ruleRemovalOutcome(
        rule({
          kind: 'action',
          action: { verb: 'hostedReview.merge', effect: 'allow' },
          state: 'proposed',
          createdBy: 'avatar',
          confirmedAt: null
        }),
        'user'
      )
    ).toBe('remove')
  })
})

const FLOOR_WRITE_SCOPE: RuleScope = { kind: 'repo', id: 'acme/payments' }

function liftingRule(
  id: string,
  verb: string,
  extra: Partial<ActionRuleSpec> = {},
  overrides: Partial<AvatarRule> = {}
): AvatarRule {
  return rule({
    id,
    kind: 'action',
    action: { verb, effect: 'allowFloor', ...extra },
    scope: FLOOR_WRITE_SCOPE,
    ...overrides
  })
}

const MATCHES_ANY = { matches: () => true }
const HOLDS = (_condition: AvatarRuleCondition) => true

describe('allowFloor rule state', () => {
  it('starts proposed for the avatar, because it grants authority', () => {
    const spec = { kind: 'action', action: { verb: 'worktree.rm', effect: 'allowFloor' } } as const
    expect(newAvatarRuleState(spec, 'avatar', NOW)).toEqual({
      state: 'proposed',
      confirmedAt: null
    })
    expect(ruleIsNarrowing(spec)).toBe(false)
  })

  it('starts active and confirmed when you make it', () => {
    expect(
      newAvatarRuleState(
        { kind: 'action', action: { verb: 'worktree.rm', effect: 'allowFloor' } },
        'user',
        NOW
      )
    ).toEqual({ state: 'active', confirmedAt: NOW })
  })

  it('is not a plain allow or refuse for effectiveActionRule', () => {
    const lifting = liftingRule('lift', 'worktree.rm', { condition: 'merged' })
    expect(effectiveActionRule([lifting], 'worktree.rm', PAYMENTS)).toBeNull()
    expect(actionRuleVerdict([lifting], 'worktree.rm', PAYMENTS)).toEqual({
      kind: 'pass',
      ruleId: null
    })
  })

  it('does not authorize a settlement', () => {
    const lifting = liftingRule('lift', 'ask.answer')
    expect(settleAllowed(lifting, { ...heldLoopCap('ask') })).toBe(false)
  })
})

describe('floorLiftingRule', () => {
  it('lifts a removal verb when its condition holds', () => {
    const lifting = liftingRule('lift', 'worktree.rm', { condition: 'merged' })
    expect(
      floorLiftingRule([lifting], 'worktree.rm', PAYMENTS, { conditionHolds: HOLDS })?.id
    ).toBe('lift')
  })

  it('refuses a conditioned rule when the condition does not hold or cannot be checked', () => {
    const lifting = liftingRule('lift', 'worktree.rm', { condition: 'merged' })
    expect(
      floorLiftingRule([lifting], 'worktree.rm', PAYMENTS, { conditionHolds: () => false })
    ).toBeNull()
    expect(floorLiftingRule([lifting], 'worktree.rm', PAYMENTS, {})).toBeNull()
  })

  it('refuses a condition that is not valid for the verb', () => {
    const lifting = liftingRule('lift', 'automation.remove', { condition: 'merged' })
    expect(
      floorLiftingRule([lifting], 'automation.remove', PAYMENTS, { conditionHolds: HOLDS })
    ).toBeNull()
  })

  it('lifts a removal verb that carries no condition', () => {
    const lifting = liftingRule('lift', 'heimdall.remove')
    expect(floorLiftingRule([lifting], 'heimdall.remove', PAYMENTS, {})?.id).toBe('lift')
  })

  it('never lifts a verb outside LIFTABLE', () => {
    for (const verb of ['settings.set', 'hostedReview.merge', 'loops:create', 'toString']) {
      const lifting = liftingRule('lift', verb)
      expect(
        floorLiftingRule([lifting], verb, PAYMENTS, { pattern: MATCHES_ANY, conditionHolds: HOLDS })
      ).toBeNull()
    }
  })

  it('requires a pattern on approval.respond, and a match', () => {
    const noPattern = liftingRule('bare', 'approval.respond')
    const withPattern = liftingRule('pat', 'approval.respond', {
      pattern: { kind: 'command', value: 'pnpm test' }
    })
    expect(
      floorLiftingRule([noPattern], 'approval.respond', PAYMENTS, { pattern: MATCHES_ANY })
    ).toBeNull()
    expect(floorLiftingRule([withPattern], 'approval.respond', PAYMENTS, {})).toBeNull()
    expect(
      floorLiftingRule([withPattern], 'approval.respond', PAYMENTS, {
        pattern: { matches: () => false }
      })
    ).toBeNull()
    expect(
      floorLiftingRule([withPattern], 'approval.respond', PAYMENTS, { pattern: MATCHES_ANY })?.id
    ).toBe('pat')
  })

  it('hands the rule pattern to the matcher', () => {
    const seen: unknown[] = []
    const withPattern = liftingRule('pat', 'approval.respond', {
      pattern: { kind: 'tool', value: 'Edit', scriptDigest: 'abc' }
    })
    floorLiftingRule([withPattern], 'approval.respond', PAYMENTS, {
      pattern: {
        matches: (pattern) => {
          seen.push(pattern)
          return true
        }
      }
    })
    expect(seen).toEqual([{ kind: 'tool', value: 'Edit', scriptDigest: 'abc' }])
  })

  it('refuses a pattern on a verb that does not take one', () => {
    const lifting = liftingRule('lift', 'worktree.rm', {
      pattern: { kind: 'command', value: 'rm' }
    })
    expect(
      floorLiftingRule([lifting], 'worktree.rm', PAYMENTS, {
        pattern: MATCHES_ANY,
        conditionHolds: HOLDS
      })
    ).toBeNull()
  })

  it('lifts heimdall:command only for disarm', () => {
    const lifting = liftingRule('lift', 'heimdall:command')
    expect(
      floorLiftingRule([lifting], 'heimdall:command', PAYMENTS, { heimdallCommandKind: 'disarm' })
        ?.id
    ).toBe('lift')
    expect(
      floorLiftingRule([lifting], 'heimdall:command', PAYMENTS, { heimdallCommandKind: 'delete' })
    ).toBeNull()
    expect(floorLiftingRule([lifting], 'heimdall:command', PAYMENTS, {})).toBeNull()
  })

  it('ignores rules that are unconfirmed, proposed, removed or out of scope', () => {
    const base = { condition: 'merged' } as const
    const facts = { conditionHolds: HOLDS }
    expect(
      floorLiftingRule(
        [liftingRule('a', 'worktree.rm', base, { createdBy: 'avatar', confirmedAt: null })],
        'worktree.rm',
        PAYMENTS,
        facts
      )
    ).toBeNull()
    expect(
      floorLiftingRule(
        [liftingRule('b', 'worktree.rm', base, { state: 'proposed' })],
        'worktree.rm',
        PAYMENTS,
        facts
      )
    ).toBeNull()
    expect(
      floorLiftingRule(
        [liftingRule('c', 'worktree.rm', base, { removedAt: NOW })],
        'worktree.rm',
        PAYMENTS,
        facts
      )
    ).toBeNull()
    expect(
      floorLiftingRule(
        [liftingRule('d', 'worktree.rm', base)],
        'worktree.rm',
        {
          ...PAYMENTS,
          repoId: 'acme/web'
        },
        facts
      )
    ).toBeNull()
  })

  it('accepts an avatar rule once you confirmed it', () => {
    const confirmed = liftingRule(
      'a',
      'automation.remove',
      { condition: 'finished' },
      { createdBy: 'avatar', confirmedAt: NOW }
    )
    expect(
      floorLiftingRule([confirmed], 'automation.remove', PAYMENTS, { conditionHolds: HOLDS })?.id
    ).toBe('a')
  })

  it('picks the most specific rule that satisfies its requirements', () => {
    const broad = liftingRule(
      'broad',
      'heimdall.remove',
      {},
      { scope: { kind: 'global', id: null } }
    )
    const narrow = liftingRule(
      'narrow',
      'heimdall.remove',
      { condition: 'disarmed' },
      { scope: { kind: 'workstream', id: 'ws_pay' } }
    )
    expect(
      floorLiftingRule([broad, narrow], 'heimdall.remove', PAYMENTS, { conditionHolds: HOLDS })?.id
    ).toBe('narrow')
    expect(
      floorLiftingRule([broad, narrow], 'heimdall.remove', PAYMENTS, {
        conditionHolds: () => false
      })?.id
    ).toBe('broad')
  })

  it('lets a refuse rule at equal or greater specificity win, and a narrower lift beat a broader refuse', () => {
    const lift = liftingRule('lift', 'orchestration.abandon', { condition: 'stopped' })
    const sameScopeRefuse = actionRule(
      'refuse',
      'orchestration.abandon',
      'refuse',
      FLOOR_WRITE_SCOPE
    )
    const narrowerRefuse = actionRule('refuse-ws', 'orchestration.abandon', 'refuse', {
      kind: 'workstream',
      id: 'ws_pay'
    })
    const broaderRefuse = actionRule('refuse-global', 'orchestration.abandon', 'refuse', {
      kind: 'global',
      id: null
    })
    const facts = { conditionHolds: HOLDS }
    expect(
      floorLiftingRule([lift, sameScopeRefuse], 'orchestration.abandon', PAYMENTS, facts)
    ).toBeNull()
    expect(
      floorLiftingRule([narrowerRefuse, lift], 'orchestration.abandon', PAYMENTS, facts)
    ).toBeNull()
    expect(
      floorLiftingRule([broaderRefuse, lift], 'orchestration.abandon', PAYMENTS, facts)?.id
    ).toBe('lift')
  })
})

describe('judgment rules over question-only kinds', () => {
  it('covers an orchestration gate or an agent tool request when the rule lists it', () => {
    const judgment = rule({ coversKinds: ['orchestration-gate', 'ask'] })
    expect(ruleCoversItem(judgment, 'orchestration-gate')).toBe(true)
    expect(ruleCoversItem(judgment, 'agent-tool-request')).toBe(false)
    expect(ruleCoversItem(judgment, 'ask')).toBe(true)
  })

  it('keeps the inbox kinds that are yours out of settleable kinds', () => {
    expect(settleableKinds(['ask', 'workstream-decision', 'reopened', 'ask', 'failed'])).toEqual([
      'ask',
      'failed'
    ])
  })
})

describe('questionAnswerRefusal', () => {
  const covering = rule({
    coversKinds: ['orchestration-gate'],
    scope: { kind: 'repo', id: 'acme/payments' }
  })

  it('lets a confirmed, in-scope rule that covers the kind answer', () => {
    expect(questionAnswerRefusal(covering, 'orchestration-gate', PAYMENTS)).toBeNull()
  })

  it('names why a rule may not answer', () => {
    expect(questionAnswerRefusal(covering, 'ask', PAYMENTS)).toBe('rule-does-not-cover')
    expect(
      questionAnswerRefusal(covering, 'orchestration-gate', { ...PAYMENTS, repoId: 'acme/web' })
    ).toBe('rule-out-of-scope')
    expect(
      questionAnswerRefusal(
        rule({ ...covering, createdBy: 'avatar', confirmedAt: null }),
        'orchestration-gate',
        PAYMENTS
      )
    ).toBe('rule-unconfirmed')
    expect(
      questionAnswerRefusal(
        rule({ kind: 'action', action: { verb: 'ask.answer', effect: 'refuse' } }),
        'ask',
        PAYMENTS
      )
    ).toBe('rule-does-not-authorize')
  })
})

describe('ruleLimitSuffix', () => {
  it('states a pattern, a condition and the unmerged-work limit', () => {
    expect(
      ruleLimitSuffix({
        verb: 'approval.respond',
        pattern: { kind: 'command', value: 'pnpm test' }
      })
    ).toBe(' Only for command `pnpm test`.')
    expect(ruleLimitSuffix({ verb: 'worktree.rm', condition: 'merged' })).toBe(
      ' Only when merged. Never removes unmerged work.'
    )
    expect(ruleLimitSuffix({ verb: 'automation.remove' })).toBe('')
  })
})

describe('ruleProposalSuffix', () => {
  it('names the agent a proposal followed, and says nothing when there was none', () => {
    expect(ruleProposalSuffix('chat chat-1')).toBe(' Proposed after reading chat chat-1.')
    expect(ruleProposalSuffix(undefined)).toBe('')
  })
})
