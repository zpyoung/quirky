import { emptyBudget, foldBudget, summarizeBudget } from '@quirky/plugin-sdk/budget-reservations'
import { expect, it } from 'vitest'
import { planAnalysis, type AnalysisRequest } from './analysis-job'
import { toSpendUsage } from './authorized-spend'
import {
  AS_OF,
  digest,
  harmfulRuns,
  snapshotOf,
  STALE_COMPLETION,
  WINDOW
} from './proposal-fixtures'
import { snapshotDigest } from './run-observation'

const PLENTY = { limitMicros: 100, remainingMicros: 100, remainingIsUpperBound: false }
const plan = (changes: Partial<AnalysisRequest> = {}) =>
  planAnalysis({
    schedule: { enabled: true },
    trigger: 'scheduled',
    window: WINDOW,
    running: [],
    completed: [],
    snapshotDigest: snapshotDigest(snapshotOf(harmfulRuns())),
    patterns: [STALE_COMPLETION],
    settingsDigest: digest('1'),
    budget: PLENTY,
    now: AS_OF,
    ...changes
  })
const skipped = (changes: Partial<AnalysisRequest>): string | null => {
  const result = plan(changes)
  return result.kind === 'skip' ? result.reason : null
}

it('runs once for the same snapshot, window, patterns and settings', () => {
  const { analysisId } = plan()
  const completed = [analysisId ?? '']
  expect(skipped({ completed })).toBe('already_analyzed')
  expect(skipped({ completed, trigger: 'manual' })).toBe('already_analyzed')
  expect(skipped({ running: completed })).toBe('already_running')
  for (const change of [
    { snapshotDigest: snapshotDigest(snapshotOf(harmfulRuns().slice(1))) },
    { patterns: [{ ...STALE_COMPLETION, version: 2 }] },
    { window: { ...WINDOW, from: 1 } },
    { settingsDigest: digest('2') }
  ]) {
    expect(plan({ completed, ...change }).kind).toBe('run')
  }
})

it('is opt-in, and looks only at a closed window', () => {
  expect(skipped({ schedule: { enabled: false } })).toBe('schedule_disabled')
  expect(plan({ schedule: { enabled: false }, trigger: 'manual' }).kind).toBe('run')
  expect(skipped({ now: WINDOW.to - 1 })).toBe('window_still_open')
})

it('does not run without money it knows it has', () => {
  const opened = foldBudget(emptyBudget(), {
    type: 'open',
    allowance: { id: 'analysis', parentId: null, state: 'open', limits: { costMicros: 100 } }
  }).state
  const reserved = foldBudget(opened, {
    type: 'reserve',
    now: 1,
    operation: {
      opId: 'op',
      digest: digest('1'),
      allowanceId: 'analysis',
      kind: 'worker',
      pool: 'work',
      round: null,
      slots: 1,
      uses: {},
      metered: true,
      bound: { costMicros: 40, activeMs: null },
      boundKind: { costMicros: 'estimate', activeMs: 'none' }
    }
  }).state
  const sent = foldBudget(reserved, { type: 'dispatch', opId: 'op', now: 2 }).state
  const unmeasured = foldBudget(sent, {
    type: 'finish',
    opId: 'op',
    quality: 'unavailable',
    activeMs: null
  }).state
  const usage = (state: typeof opened) => toSpendUsage(summarizeBudget(state, 'analysis'))
  expect(plan({ budget: usage(opened) }).kind).toBe('run')
  expect(skipped({ budget: usage(unmeasured) })).toBe('usage_unknown')
  expect(skipped({ budget: null })).toBe('usage_unknown')
  expect(skipped({ budget: { ...PLENTY, limitMicros: null, remainingMicros: null } })).toBe(
    'budget_missing'
  )
  expect(skipped({ budget: { ...PLENTY, remainingMicros: 0 } })).toBe('budget_exhausted')
})
