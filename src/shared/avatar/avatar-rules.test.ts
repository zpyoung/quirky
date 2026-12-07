import { describe, expect, it } from 'vitest'
import {
  actionRuleVerdict,
  effectiveActionRule,
  newAvatarRuleState,
  ruleRemovalOutcome,
  settleAllowed,
  type AvatarRuleContext
} from './avatar-rules'
import type {
  ActionRuleEffect,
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
