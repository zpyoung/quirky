import type { BudgetOperation, BudgetState } from '@quirky/plugin-sdk/budget-reservations'
import { describe, expect, it } from 'vitest'
import { fixtureDigest } from './experiment-fixtures'
import { openRepairLedger, repairUsage } from './repair-accounting'
import {
  nextRepairAction,
  refereeSignals,
  resetHandoffProblems,
  type RefereeAnswer,
  type RepairStrategy
} from './repair-policy'
import { bindOwnUsage, foldBudgetEvents } from './trial-budget'

const perTrial = { costMicros: 1_000, activeMs: 10_000 }

/** Reserves, sends and settles one scripted call. A null cost is a call that was never measured. */
function spend(
  budget: BudgetState,
  kind: BudgetOperation['kind'],
  opId: string,
  costMicros: number | null
) {
  const { budget: sent, refusal } = foldBudgetEvents(budget, [
    {
      type: 'reserve',
      now: 1,
      operation: {
        opId,
        digest: opId,
        allowanceId: 'trial-1',
        kind,
        pool: 'work',
        round: null,
        slots: 1,
        uses: {},
        metered: true,
        bound: { costMicros: 200, activeMs: 100 },
        boundKind: { costMicros: 'enforced', activeMs: 'enforced' }
      }
    },
    { type: 'dispatch', opId, now: 1 },
    bindOwnUsage(opId)
  ])
  if (refusal) {
    return { budget, refusal: refusal.reason }
  }
  const quality = costMicros === null ? 'unavailable' : 'reported'
  return {
    refusal: null,
    budget: foldBudgetEvents(sent, [
      {
        type: 'observe',
        sourceKey: opId,
        opId,
        cumulativeMicros: costMicros,
        quality,
        final: true
      },
      { type: 'finish', opId, quality, activeMs: 10 }
    ]).budget
  }
}

/** A worker that passes its check after `fixesAfter` repairs. */
function runScript(strategy: RepairStrategy, fixesAfter: number, answers: RefereeAnswer[]) {
  let { budget } = spend(
    openRepairLedger('trial-1', perTrial, ['costMicros']),
    'worker',
    'work',
    100
  )
  const actions: string[] = []
  const failedCalls: string[] = []
  let repairs = 0
  let referee: RefereeAnswer = { status: 'not-asked' }
  for (let step = 1; ; step += 1) {
    const { action } = nextRepairAction({
      strategy,
      repairs,
      maximumRepairs: 3,
      checksPassed: repairs >= fixesAfter,
      refusal: null,
      referee,
      resetPermitted: true
    })
    actions.push(action)
    if (action === 'finish' || action === 'stop') {
      return { actions, usage: repairUsage(budget, failedCalls) }
    }
    if (action === 'ask-referee') {
      referee = answers.shift() ?? { status: 'failed' }
      const hasFailed = referee.status === 'failed'
      budget = spend(budget, 'referee', `referee-${step}`, hasFailed ? null : 20).budget
      failedCalls.push(...(hasFailed ? [`referee-${step}`] : []))
      continue
    }
    if (action === 'reset') {
      budget = spend(budget, 'reset', `reset-${step}`, 5).budget
    }
    budget = spend(budget, 'correction', `repair-${step}`, 100).budget
    repairs += 1
    referee = { status: 'not-asked' }
  }
}

describe('scripted arms', () => {
  it('runs one failure through all three strategies and charges a failed referee call', () => {
    const persistent = runScript('persistent', 2, [])
    expect(persistent.actions).toEqual(['continue', 'continue', 'finish'])
    expect(persistent.usage).toMatchObject({ costMicros: 300, repairs: 2, resets: 0 })

    const fresh = runScript('fresh', 2, [])
    expect(fresh.actions).toEqual(['reset', 'reset', 'finish'])
    expect(fresh.usage).toMatchObject({ costMicros: 310, repairs: 2, resets: 2 })

    const adaptive = runScript('adaptive', 2, [
      { status: 'failed' },
      { status: 'answered', recommendsReset: true }
    ])
    expect(adaptive.actions).toEqual(['ask-referee', 'continue', 'ask-referee', 'reset', 'finish'])
    expect(adaptive.usage).toEqual({
      costMicros: 325,
      quality: 'partial',
      // the failed call counts for its whole bound of 200
      chargedMicros: 525,
      activeMs: 60,
      repairs: 2,
      resets: 1,
      checks: 0,
      refereeCalls: 2,
      failedRefereeCalls: 1
    })
  })

  it('keeps one allowance across a reset, however often work is resent', () => {
    let { budget } = spend(
      openRepairLedger('trial-1', perTrial, ['costMicros']),
      'worker',
      'w',
      200
    )
    budget = spend(budget, 'reset', 'reset-1', 200).budget
    for (const id of ['a', 'b', 'c']) {
      budget = spend(budget, 'correction', id, 200).budget
    }
    expect(spend(budget, 'correction', 'c', 200).refusal).toBe('not-reserved')
    expect(spend(budget, 'correction', 'd', 200).refusal).toBe('limit-reached')
    expect(repairUsage(budget)).toMatchObject({ costMicros: 1_000, repairs: 3, resets: 1 })
  })
})

describe('policy', () => {
  const base = {
    strategy: 'adaptive' as const,
    repairs: 1,
    maximumRepairs: 3,
    checksPassed: false,
    refusal: null,
    referee: { status: 'answered', recommendsReset: true } as const,
    resetPermitted: true
  }
  const next = (change: Partial<Parameters<typeof nextRepairAction>[0]>) => {
    const { action, reasons } = nextRepairAction({ ...base, ...change })
    return `${action}:${reasons.map(({ code }) => code).join(' ')}`
  }

  it('resets only with permission, and never turns the fresh arm into the persistent one', () => {
    expect(next({})).toBe('reset:referee_advised_reset')
    expect(next({ resetPermitted: false })).toBe('continue:reset_not_permitted')
    expect(next({ strategy: 'fresh', resetPermitted: false })).toBe('stop:reset_not_permitted')
    expect(next({ strategy: 'persistent' })).toBe('continue:persistent_strategy')
  })

  it('stops on limits and never takes a missing check for a pass', () => {
    expect(next({ repairs: 3 })).toBe('stop:repairs_exhausted')
    expect(next({ refusal: 'limit-reached' })).toBe('stop:budget_limit_reached')
    expect(next({ checksPassed: null })).toBe('stop:checks_unknown')
    expect(next({ checksPassed: true, repairs: 3 })).toBe('finish:checks_passed')
  })
})

describe('what crosses a reset', () => {
  const failure = { id: 'test-1', digest: fixtureDigest('failure') }
  const hidden = { id: 'hidden-1', digest: fixtureDigest('hidden') }
  const claim = { id: 'claim-1', digest: fixtureDigest('claim') }
  const pinned = {
    implementationDigest: fixtureDigest('code'),
    requirementsDigest: fixtureDigest('requirements'),
    instructionsDigest: fixtureDigest('instructions')
  }
  const before = {
    ...pinned,
    failures: [
      { ...failure, verified: true, workerVisible: true },
      { ...hidden, verified: true, workerVisible: false },
      { ...claim, verified: false, workerVisible: true }
    ]
  }
  const problems = (after: unknown) => resetHandoffProblems(before, after).map(({ code }) => code)

  it('allows the four inputs and refuses changed code, hidden failures and anything extra', () => {
    expect(problems({ ...pinned, failures: [failure] })).toEqual([])
    expect(
      problems({ ...pinned, implementationDigest: fixtureDigest('edited'), failures: [failure] })
    ).toEqual(['implementation_changed'])
    expect(problems({ ...pinned, failures: [hidden, claim] })).toEqual([
      'failure_is_hidden',
      'failure_not_verified',
      'failure_left_out'
    ])
    expect(problems({ ...pinned, failures: [], conversation: 'summary' })).toEqual([
      'handoff_input_not_allowed'
    ])
  })
})

it('gives the referee the same signals whatever the labels and scores say', () => {
  const history = { version: 1, coverage: 'all-actions', ending: 'running', events: [] }
  const signals = (secret: Record<string, unknown>, hiddenStatus: 'passed' | 'failed') => {
    const progress = {
      repairs: 1,
      maximumRepairs: 3,
      remainingMicros: 500,
      remainingMs: null,
      checks: [
        { id: 'unit', status: 'failed' as const, workerVisible: true, ...secret },
        { id: 'hidden', status: hiddenStatus, workerVisible: false }
      ],
      history,
      ...secret
    }
    return refereeSignals(progress)
  }
  const seen = signals({ stalled: true, score: 0 }, 'failed')
  expect(seen).toEqual(signals({ stalled: false, score: 1 }, 'passed'))
  expect(seen).toEqual({
    repairs: 1,
    maximumRepairs: 3,
    remainingMicros: 500,
    remainingMs: null,
    visibleChecks: [{ id: 'unit', status: 'failed' }],
    history
  })
  // a label tucked into the history makes it unreadable instead of passing through
  expect(
    refereeSignals({ ...seen, checks: [], history: { ...history, stalled: true } }).history
  ).toBeNull()
})
