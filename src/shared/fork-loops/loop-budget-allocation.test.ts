import { describe, expect, it } from 'vitest'
import {
  allocateAttempt,
  pauseForBudgetRefusal,
  rankAllocations,
  type AllocationAttempt,
  type AllocationInput
} from './loop-budget-allocation'

function attempt(overrides: Partial<AllocationAttempt> = {}): AllocationAttempt {
  return {
    activity: 'work',
    gain: 'none',
    gainValue: null,
    approach: 'cache-keys',
    costMicros: 1_000_000,
    ...overrides
  }
}

function allocate(attempts: AllocationAttempt[], overrides: Partial<AllocationInput> = {}) {
  return allocateAttempt({ refusal: null, attempts, noProgress: true, ...overrides })
}

const stuck = attempt()
const gained = attempt({ gain: 'gained', gainValue: 4, costMicros: 2_000_000 })
const unmeasured = attempt({ gain: 'unmeasured' })
const waiting = attempt({ activity: 'waiting', gain: 'unmeasured' })

describe('allocateAttempt', () => {
  it('refuses even a productive loop when a limit does (B1)', () => {
    expect(allocate([stuck, gained], { refusal: 'limit-reached' })).toMatchObject({
      rule: 'B1',
      granted: false
    })
  })

  it('keeps the final-check reserve from exploration (B2)', () => {
    expect(allocate([gained, gained], { refusal: 'final-check-reserve' })).toMatchObject({
      rule: 'B2',
      granted: false
    })
  })

  it('funds initial diagnosis until two attempts exist (B3)', () => {
    expect(allocate([stuck])).toMatchObject({ rule: 'B3', granted: true })
    expect(allocate([stuck, stuck]).rule).not.toBe('B3')
  })

  it('keeps funding slow verified progress (B4)', () => {
    const slow = attempt({ gain: 'gained', gainValue: 1, costMicros: 50_000_000 })
    expect(allocate([stuck, stuck, stuck, slow])).toMatchObject({
      rule: 'B4',
      granted: true,
      gainPerDollar: 0.02
    })
  })

  it.each([
    ['unmeasured', unmeasured],
    ['waiting', waiting],
    ['a healthy sample', attempt({ activity: 'healthy' })]
  ])('does not call an attempt low value when it was %s (B5)', (_name, latest) => {
    expect(allocate([stuck, stuck, stuck, latest])).toMatchObject({ rule: 'B5', granted: true })
  })

  it('refuses the fourth attempt on one approach with no gain (B6)', () => {
    expect(allocate([stuck, stuck, stuck])).toMatchObject({ rule: 'B6', granted: false })
  })

  it('still finds low-value retries with an unmeasured attempt or a wait between them (B6)', () => {
    expect(allocate([stuck, stuck, unmeasured, waiting, stuck])).toMatchObject({
      rule: 'B6',
      granted: false
    })
  })

  it('funds low-value retries and says so when the no-progress pause is off (B6)', () => {
    const decision = allocate([stuck, stuck, stuck], { noProgress: false })
    expect(decision).toMatchObject({ rule: 'B6', granted: true })
    expect(decision.explanation).toContain('no-progress pause is off')
  })

  it.each([
    ['approaches differ', [stuck, attempt({ approach: 'rewrite' }), stuck]],
    ['the approach is unknown', [1, 2, 3].map(() => attempt({ approach: null }))],
    ['only two failed since the last gain', [gained, stuck, stuck]]
  ])('grants one more attempt when %s (B7)', (_name, attempts) => {
    expect(allocate(attempts)).toMatchObject({ rule: 'B7', granted: true })
  })
})

describe('rankAllocations', () => {
  it('puts verified progress first, then value for money, then the older request', () => {
    const request = (id: string, requestedAt: number, attempts: AllocationAttempt[]) => ({
      id,
      requestedAt,
      decision: allocate(attempts)
    })
    const cheap = { ...gained, costMicros: 1_000_000 }
    const ranked = rankAllocations([
      request('refused', 0, [stuck, stuck, stuck]),
      request('one-more', 1, [stuck, stuck]),
      request('unmeasured', 2, [stuck, unmeasured]),
      request('diagnosis-late', 9, []),
      request('diagnosis-early', 3, [stuck]),
      request('unpriced', 4, [stuck, { ...gained, costMicros: null }]),
      request('dear', 5, [stuck, gained]),
      request('cheap', 6, [stuck, cheap])
    ])
    expect(ranked.map(({ id }) => id)).toEqual([
      'cheap',
      'dear',
      'unpriced',
      'diagnosis-early',
      'diagnosis-late',
      'unmeasured',
      'one-more'
    ])
  })
})

describe('pauseForBudgetRefusal', () => {
  it('uses a cap reason for the cap that ran out', () => {
    expect(pauseForBudgetRefusal('limit-reached', 'costMicros')).toEqual({ reason: 'cap-cost' })
    expect(pauseForBudgetRefusal('final-check-reserve', 'activeMs')).toEqual({
      reason: 'cap-time',
      detail: 'final-check-reserve'
    })
  })

  // The avatar answers a cost cap pause by raising the cap, which would not fix any of these.
  it.each([
    'usage-unmeasured',
    'unbounded',
    'resets-limit',
    'allowance-closed',
    'round-invalid'
  ] as const)('never asks for a higher cap for %s', (refusal) => {
    expect(pauseForBudgetRefusal(refusal, 'costMicros').reason).not.toMatch(/^cap-/)
  })
})
