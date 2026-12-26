import { describe, expect, it } from 'vitest'
import {
  completeObjective,
  makeAdaptiveLoop,
  olderHostExpectation,
  olderHostWithResult,
  pendingRestore
} from './adaptive-loop.test-fixture'
import { LOOPS_DECISIONS_RUNTIME_CAPABILITY } from './capability'
import {
  LOOP_UNAVAILABLE_ACTION_TEXT,
  loopActionAvailability,
  type LoopActionContext,
  type LoopActionId
} from './loop-action-availability'
import type { PendingLoopDecision } from './loop-owner-decision'

function context(
  pending: PendingLoopDecision | undefined,
  overrides: Partial<LoopActionContext> = {}
): LoopActionContext {
  return {
    loop: makeAdaptiveLoop(completeObjective, null, {
      state: 'paused',
      ownerDecisions: pending ? { pending } : {}
    }),
    capabilities: [LOOPS_DECISIONS_RUNTIME_CAPABILITY],
    contact: 'live',
    ...overrides
  }
}

const blocked = { ...pendingRestore, approvalBlocked: 'recovery-unsupported' as const }
const raced = (state: 'conflict' | 'applied'): LoopActionContext =>
  context(undefined, {
    loop: {
      state: 'paused',
      race: { id: 'race-1', revision: 1, state, workers: { total: 2, working: 0 } }
    }
  })
const applying = context(undefined, {
  loop: {
    state: 'paused',
    ownerDecisions: { last: { id: 'd', kind: 'restore', state: 'approved', at: 1 } }
  }
})

describe('loopActionAvailability', () => {
  it.each<[string, LoopActionId, LoopActionContext, string]>([
    ['a pending decision holds resume', 'resume', context(pendingRestore), 'decision-required'],
    ['a race that waits for an answer holds resume', 'resume', raced('conflict'), 'race-waiting'],
    ['a running change holds resume', 'resume', applying, 'decision-running'],
    ['a running change can not be answered', 'approve-decision', applying, 'decision-running'],
    [
      'a host without recovery refuses approval',
      'approve-decision',
      context(blocked),
      'recovery-unsupported'
    ],
    [
      'a host that has not answered can not take a decision',
      'decline-decision',
      context(pendingRestore, { capabilities: null }),
      'host-checking'
    ],
    ['a lost host takes nothing', 'stop', context(undefined, { contact: 'lost' }), 'host-lost']
  ])('%s', (_name, action, given, reason) => {
    expect(loopActionAvailability(action, given)).toEqual({ available: false, reason })
  })

  it('holds resume at an exhausted cost or time cap, like the CLI', () => {
    const atCost = makeAdaptiveLoop(
      completeObjective,
      null,
      { state: 'paused', pauseReason: 'cap-cost', costUsd: 5 },
      { config: { caps: { maxIterations: 10, maxCostUsd: 5 } } }
    )
    expect(
      loopActionAvailability('resume', { loop: atCost, capabilities: [], contact: 'live' })
    ).toEqual({
      available: false,
      reason: 'limit-reached'
    })
    const atTime = makeAdaptiveLoop(
      completeObjective,
      null,
      { state: 'paused', pauseReason: 'cap-time' },
      { config: { caps: { maxIterations: 10, maxActiveMinutes: 2 } } }
    )
    expect(
      loopActionAvailability('resume', { loop: atTime, capabilities: [], contact: 'live' })
    ).toEqual({
      available: false,
      reason: 'limit-reached'
    })
  })

  it('resumes under a cap, and at the iteration cap with more iterations to add', () => {
    const under = makeAdaptiveLoop(
      completeObjective,
      null,
      { state: 'paused', pauseReason: 'cap-cost', costUsd: 1 },
      { config: { caps: { maxIterations: 10, maxCostUsd: 5 } } }
    )
    expect(
      loopActionAvailability('resume', { loop: under, capabilities: [], contact: 'live' })
    ).toEqual({
      available: true
    })
    const atIterations = makeAdaptiveLoop(completeObjective, null, {
      state: 'paused',
      pauseReason: 'cap-iterations',
      iterationsCompleted: 10
    })
    expect(
      loopActionAvailability('resume', { loop: atIterations, capabilities: [], contact: 'live' })
    ).toEqual({ available: true })
  })

  it('resumes a loop whose race has ended', () => {
    expect(loopActionAvailability('resume', raced('applied'))).toEqual({ available: true })
  })

  it('always lets the user decline a change they can not approve', () => {
    expect(loopActionAvailability('decline-decision', context(blocked))).toEqual({
      available: true
    })
  })

  it('leaves the ordinary controls on for a host that has not named its features', () => {
    for (const action of ['pause', 'stop', 'steer', 'edit'] as const) {
      const running = { state: 'running' as const }
      expect(
        loopActionAvailability(action, { loop: running, capabilities: null, contact: 'live' })
      ).toEqual({ available: true })
    }
  })

  it('gives an older host one reason for both answers', () => {
    const { actions, reason, reasonText } = olderHostExpectation
    for (const action of actions) {
      expect(loopActionAvailability(action, { ...olderHostWithResult, contact: 'live' })).toEqual({
        available: false,
        reason
      })
    }
    expect(LOOP_UNAVAILABLE_ACTION_TEXT[reason]).toBe(reasonText)
  })
})
