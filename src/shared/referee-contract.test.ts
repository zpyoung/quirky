import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assessProgress,
  comparableFailure,
  consultReferee,
  decideReferee,
  isProgressInput,
  refereeHandoffChoice,
  refereeSignals,
  settleRefereeOutcome,
  type RefereeProvider
} from '../packages/plugin-sdk/referee'
import type { ProgressFinding } from '../packages/plugin-sdk/progress-matcher'
import {
  REFEREE_DECISION_FIXTURES,
  REFEREE_FIXTURES,
  REFEREE_REFUSED_INPUTS
} from '../packages/plugin-sdk/referee-fixtures'

const BOUNDS = { timeMs: 1000, costUsd: 0.5 }
const [firstDecision] = REFEREE_DECISION_FIXTURES
if (!firstDecision) {
  throw new Error('No decision fixtures')
}
const { input: stalled, recommendation: advice, policy, host } = firstDecision

afterEach(() => {
  vi.useRealTimers()
})

describe('progress assessment', () => {
  it.each(REFEREE_FIXTURES)('$name', ({ input, expected }) => {
    expect(assessProgress(input)).toMatchObject({
      checkpoint: null,
      wake: null,
      ...expected,
      evidence: expect.arrayContaining(expected.evidence)
    })
    expect(assessProgress(input)?.evidence).toHaveLength(expected.evidence.length)
  })

  it.each(REFEREE_REFUSED_INPUTS)('refuses $name', async ({ input }) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these fixtures stand for what an engine must never be able to pass.
    const refused = input as typeof stalled
    expect(assessProgress(refused)).toBeNull()
    const provider = vi.fn<RefereeProvider>()
    expect(await consultReferee({ input: refused, provider, bounds: BOUNDS })).toMatchObject({
      recommendation: null,
      problem: 'malformed_input'
    })
    expect(provider).not.toHaveBeenCalled()
  })

  it('compares two runs of one failure without their times, addresses and line numbers', () => {
    const run = (time: string, line: number, ms: number) =>
      `${time} parser.ts:${line}:4 at 0x7f${ms} expected 2 got 3\n  Done in ${ms} ms`
    expect(comparableFailure(run('2026-01-02T03:04:05Z', 12, 130))).toBe(
      comparableFailure(run('2026-01-02T03:09:41Z', 19, 95))
    )
    expect(comparableFailure('3 failed')).not.toBe(comparableFailure('2 failed'))
    expect(comparableFailure('{"failed":3}')).not.toBe(comparableFailure('{"failed":2}'))
  })
})

describe('referee decision', () => {
  it.each(REFEREE_DECISION_FIXTURES)('$name', ({ expected, recommendation, ...request }) => {
    const record = decideReferee({
      ...request,
      consultation: {
        source: 'provider',
        recommendation,
        problem: null,
        cost: { ms: 5, usd: 0.01 }
      }
    })
    expect({ effective: record.effective, veto: record.veto?.reason ?? null }).toEqual(expected)
    expect(record).toMatchObject({ recommendation, cost: { ms: 5, usd: 0.01 }, outcome: null })
  })

  it.each([
    ['reset', 'evidence-only'],
    ['continue', 'continue'],
    ['escalate', undefined]
  ] as const)('names the session that follows an effective %s', (action, handoffPolicy) => {
    const consultation = {
      source: 'provider',
      recommendation: { ...advice, action },
      problem: null,
      cost: { ms: 0, usd: 0 }
    } as const
    const decide = (mode: 'act' | 'advise') =>
      decideReferee({
        consultation,
        input: stalled,
        policy: { ...policy, mode },
        host: { ...host, supported: [action] }
      })
    expect(refereeHandoffChoice(decide('act'))).toEqual(
      handoffPolicy ? { policy: handoffPolicy, reason: advice.reason } : null
    )
    expect(refereeHandoffChoice(decide('advise'))).toBeNull()
  })

  it('keeps how the next attempt went apart from the advice, and settles it once', () => {
    const consultation = {
      source: 'rules',
      recommendation: advice,
      problem: null,
      cost: { ms: 0, usd: 0 }
    } as const
    const record = decideReferee({ consultation, input: stalled, policy, host })
    expect(settleRefereeOutcome(record, stalled)).toBe(record)
    const [first] = stalled.attempts
    const next = { ...stalled, attempts: [...stalled.attempts, { ...first!, attempt: '4' }] }
    const settled = settleRefereeOutcome(record, next)
    expect(settled).toEqual({ ...record, outcome: { attempt: '4', progress: 'none' } })
    expect(settleRefereeOutcome(settled, stalled)).toBe(settled)
  })
})

describe('referee provider', () => {
  const consult = (provider: RefereeProvider, input = stalled) =>
    consultReferee({ input, provider, bounds: BOUNDS })

  it('passes on a valid answer with what it cost', async () => {
    const provider = vi.fn<RefereeProvider>(async () => ({
      recommendation: advice,
      costUsd: 0.02
    }))
    expect(await consult(provider)).toMatchObject({
      source: 'provider',
      recommendation: advice,
      problem: null,
      cost: { usd: 0.02 }
    })
    expect(provider.mock.calls[0]?.[0].maxUsd).toBe(0.5)
  })

  it.each([
    ['provider_unavailable', () => Promise.reject(new Error('offline'))],
    ['malformed_recommendation', async () => ({ recommendation: 'reset it', costUsd: 0 })],
    ['cost_unknown', async () => ({ recommendation: advice, costUsd: null })],
    ['cost_over_limit', async () => ({ recommendation: advice, costUsd: 0.51 })]
  ] satisfies [string, RefereeProvider][])(
    'gives no advice and lets the engine decide on %s',
    async (problem, provider) => {
      const consultation = await consult(provider)
      expect(consultation).toMatchObject({ recommendation: null, problem })
      expect(decideReferee({ consultation, input: stalled, policy, host })).toMatchObject({
        effective: null,
        veto: { reason: problem }
      })
    }
  )

  it('stops a late provider and ignores what it says afterwards', async () => {
    vi.useFakeTimers()
    let stopped = false
    const pending = consult(
      ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            stopped = true
            resolve({ recommendation: advice, costUsd: 0 })
          })
        })
    )
    await vi.advanceTimersByTimeAsync(BOUNDS.timeMs)
    expect(await pending).toMatchObject({
      recommendation: null,
      problem: 'provider_late',
      cost: { ms: 1000, usd: null }
    })
    expect(stopped).toBe(true)
  })

  it('never asks once the allowance is spent, and never offers more than is left', async () => {
    const provider = vi.fn<RefereeProvider>(async () => ({ recommendation: advice, costUsd: 0 }))
    const withCost = (spent: number | null) => ({
      ...stalled,
      allowance: { ...stalled.allowance, costUsd: { limit: 5, spent } }
    })
    expect(await consult(provider, withCost(5))).toMatchObject({ problem: 'allowance_spent' })
    expect(await consult(provider, withCost(null))).toMatchObject({ problem: 'allowance_spent' })
    expect(provider).not.toHaveBeenCalled()
    await consult(provider, withCost(4.75))
    expect(provider.mock.calls[0]?.[0].maxUsd).toBeCloseTo(0.25)
  })
})

describe('referee signals', () => {
  const SOURCE = 'matcher-internal'
  const IDENTITY = { subject: 'loop:1', objective: 'objective:1' }
  const finding = (overrides: Partial<ProgressFinding>): ProgressFinding => ({
    version: 1,
    pattern: 'identical-failure-retry',
    scope: SOURCE,
    actor: 'agent',
    status: 'open',
    reason: 'identical_failure',
    confidence: 'high',
    evidence: ['e1', 'e2', 'e3'],
    attempts: ['1', '2'],
    missingEvidence: [],
    count: 3,
    firstIndex: 0,
    lastIndex: 2,
    resolution: null,
    ...overrides
  })

  it('binds findings from the producer source scope to the checked identity', () => {
    expect(
      refereeSignals(
        [
          finding({}),
          finding({
            pattern: 'regression',
            status: 'recovered',
            confidence: 'low',
            evidence: ['e9'],
            attempts: ['3'],
            firstIndex: 3
          })
        ],
        ['1', '2', '3'],
        SOURCE,
        IDENTITY
      )
    ).toEqual([
      {
        version: 1,
        pattern: 'identical-failure-retry',
        subject: 'loop:1',
        objective: 'objective:1',
        status: 'open',
        confidence: 0.9,
        evidence: ['e1', 'e2', 'e3'],
        attempts: ['1', '2'],
        count: 3
      },
      {
        version: 1,
        pattern: 'regression',
        subject: 'loop:1',
        objective: 'objective:1',
        status: 'recovered',
        confidence: 0.4,
        evidence: ['e9'],
        attempts: ['3'],
        count: 3
      }
    ])
  })

  it('drops a finding whose source scope differs, however identical its ids and evidence', () => {
    const matching = finding({})
    const foreign = finding({ scope: 'matcher-other' })
    expect(refereeSignals([foreign], ['1', '2'], SOURCE, IDENTITY)).toEqual([])
    expect(refereeSignals([matching, foreign], ['1', '2'], SOURCE, IDENTITY)).toEqual([
      expect.objectContaining({ pattern: 'identical-failure-retry', attempts: ['1', '2'] })
    ])
  })

  it('drops findings with foreign, duplicate or empty parts whole instead of trimming them', () => {
    expect(
      refereeSignals(
        [
          finding({ attempts: ['1', '9'] }),
          finding({ attempts: ['1', '1'] }),
          finding({ evidence: [] }),
          finding({ evidence: ['e1', 'e1'] }),
          finding({ evidence: ['raw command'] })
        ],
        ['1', '2', '3'],
        SOURCE,
        IDENTITY
      )
    ).toEqual([])
  })

  it('never reads error-less evidence as confident', () => {
    expect(
      refereeSignals(
        [finding({ missingEvidence: ['error-signature'] })],
        ['1', '2'],
        SOURCE,
        IDENTITY
      )
    ).toEqual([expect.objectContaining({ confidence: 0.4 })])
  })

  it('dedupes the same finding repeated', () => {
    expect(refereeSignals([finding({}), finding({})], ['1', '2'], SOURCE, IDENTITY)).toHaveLength(1)
  })

  it('refuses an unusable source scope or identity', () => {
    expect(refereeSignals([finding({})], ['1', '2'], 'has spaces', IDENTITY)).toEqual([])
    expect(
      refereeSignals([finding({})], ['1', '2'], SOURCE, {
        subject: 'has spaces',
        objective: 'objective:1'
      })
    ).toEqual([])
  })
})

describe('old strict inputs', () => {
  it('keeps inputs without signals valid and judged the same', () => {
    const withSignals = {
      ...stalled,
      signals: [
        {
          version: 1 as const,
          pattern: 'identical-failure-retry' as const,
          subject: 'example:work',
          objective: 'goal:1',
          status: 'open' as const,
          confidence: 0.9,
          evidence: ['e1', 'e2', 'e3'],
          attempts: ['1', '2', '3'],
          count: 3
        }
      ]
    }
    const { signals: _signals, ...without } = withSignals
    expect(isProgressInput(without)).toBe(true)
    expect(isProgressInput(withSignals)).toBe(true)
    // The stall is already proven by the attempts, so signals change nothing here;
    // an older strict consumer reading the signal-free shape judges it identically.
    expect(assessProgress(without)).toEqual(assessProgress(withSignals))
    expect(assessProgress(without)).toMatchObject({ action: 'reset', confidence: 0.9 })
  })
})
