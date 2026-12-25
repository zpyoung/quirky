import { describe, expect, it } from 'vitest'
import type { ResourceView } from '../../packages/plugin-sdk/live-resources'
import { readRecentRuns, readRunDelivery } from './live-run-view'
import {
  describeFollowing,
  describeRecentRun,
  describeRunDelivery,
  runHeadline
} from './live-run-wording'
import type { PairedResourceState } from './paired-resource-follower'

const t = (_key: string, fallback: string, options: Record<string, unknown> = {}) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options[name]))

type Records = Record<string, Record<string, unknown>>

function viewOf(records: Records): ResourceView {
  return {
    address: {
      version: 1,
      hostId: 'local',
      projectKey: 'folder:notes',
      provider: 'quirky.pipelines',
      type: 'run-delivery',
      key: 'run-1',
      keyspace: 1,
      schema: 1
    },
    cursor: { schema: 1, epoch: 'e1', revision: 4 },
    records: new Map(Object.entries(records)),
    expiresAt: 10_000,
    freshness: { observedAt: 1000, staleAt: 5000 },
    coverage: { state: 'complete', missing: [] },
    health: { state: 'healthy', reason: null }
  }
}

const SUMMARY = {
  runId: 'run-1',
  delivery: 'running',
  status: 'running',
  currentStageId: 'build',
  progress: { done: 1, total: 3 },
  verification: { state: 'unverified', verified: 1, required: 2 },
  cost: { currency: 'USD', micros: '1250000', quality: 'estimated' },
  sources: [
    { id: 'run', state: 'current', revision: 12 },
    { id: 'cost', state: 'current', revision: 9 },
    { id: 'verification', state: 'current', revision: 4 }
  ]
}
const check = (state: string, digest: string, at: string) => ({ memberId: 'm', state, digest, at })
const STAGES = {
  'stage.0': {
    stageId: 'reproduce',
    name: 'Reproduce',
    verification: {
      check: 'test-fails-now',
      checks: [check('verified', 'ba5e11ne0000ffff', '2026-01-03T00:00:00Z')]
    }
  },
  'stage.1': {
    stageId: 'build',
    name: 'Build',
    attempt: 2,
    pendingDecision: 'stage-approval',
    verification: {
      check: 'tests-pass',
      checks: [
        check('verified', 'aaaaaaaaaaaaaaaa', '2026-01-01T00:00:00Z'),
        check('verified', 'bbbbbbbbbbbbbbbb', '2026-01-02T00:00:00Z'),
        check('failed', 'cccccccccccccccc', '2026-01-04T00:00:00Z')
      ]
    }
  }
}
const rowsOf = (records: Records) => {
  const run = readRunDelivery(viewOf(records))
  return Object.fromEntries(
    (run ? describeRunDelivery(run, t) : []).map(({ label, lines }) => [
      label,
      lines.map(({ text }) => text)
    ])
  )
}

describe('a run in words', () => {
  it('names the stage, the decision, the checks and the newest commit a result check passed on', () => {
    expect(rowsOf({ summary: SUMMARY, ...STAGES })).toEqual({
      Delivery: ['In progress'],
      'Waiting for you': ['Approve this stage’s work'],
      Stage: ['Build', 'Attempt 2'],
      Progress: ['1 of 3 stages done'],
      'Required checks': ['1 of 2 passed'],
      'Last verified commit': ['bbbbbbbbbbbb'],
      Cost: [expect.stringMatching(/1[.,]25.*, estimated/)]
    })
  })

  it('never reads a gap as a pass, a zero or a total', () => {
    const rows = rowsOf({
      summary: {
        runId: 'run-1',
        delivery: 'a state from a newer version',
        sources: [
          { id: 'run', state: 'stale', revision: 12 },
          { id: 'cost', state: 'withheld', revision: null },
          { id: 'verification', state: 'missing', revision: null }
        ]
      }
    })
    expect(rows).toEqual({
      Delivery: ['Can’t tell yet whether this was delivered'],
      Progress: ['May be out of date'],
      'Required checks': ['Not recorded'],
      'Last verified commit': ['Unknown'],
      Cost: ['Not shared with this device']
    })
  })

  it('says that a mixed or incomplete cost has no exact total', () => {
    const costOf = (cost: object) => rowsOf({ summary: { ...SUMMARY, cost } }).Cost
    expect(costOf({ currency: null, micros: null, quality: 'partial' })).toEqual([
      'No single total is available'
    ])
    expect(costOf({ currency: 'USD', micros: '1000000', quality: 'a newer quality' })).toEqual([
      expect.stringContaining('some costs are missing')
    ])
  })

  it('says something bounded for text and reasons it does not know', () => {
    const runs = readRecentRuns(
      viewOf({
        'recent.1': { runId: 'older', pipelineName: 'Nightly', status: 'stopped' },
        'recent.0': {
          runId: 'newer',
          pipelineName: 'x'.repeat(5000),
          status: 'running',
          stageName: 'Build',
          pendingDecision: 'constructor',
          progress: { done: 1, total: 3 }
        },
        'recent.2': { pipelineName: 'No ID' }
      })
    )
    expect(runs.map(({ runId }) => runId)).toEqual(['newer', 'older'])
    expect(runs[0].pipelineName).toHaveLength(200)
    expect(runs.map((run) => describeRecentRun(run, t))).toEqual([
      'In progress · Build · Waiting for a decision · 1 of 3 stages done',
      'Stopped'
    ])
  })

  it('keeps its headline while only counts, costs and the revision move', () => {
    const headline = (summary: Records[string]) => {
      const run = readRunDelivery(viewOf({ summary, ...STAGES }))
      return run && runHeadline(run, t)
    }
    expect(headline(SUMMARY)).toBe('In progress. Build. Approve this stage’s work')
    expect(
      headline({
        ...SUMMARY,
        progress: { done: 2, total: 3 },
        cost: { ...SUMMARY.cost, micros: '9' },
        sources: [{ id: 'run', state: 'current', revision: 13 }]
      })
    ).toBe(headline(SUMMARY))
    expect(headline({ ...SUMMARY, delivery: 'stopped' })).not.toBe(headline(SUMMARY))
  })
})

describe('the connection in words', () => {
  const live: PairedResourceState = {
    status: 'live',
    view: viewOf({}),
    clockOffset: 1000
  }
  it.each([
    ['just read', live, 0, { notice: null, canShow: true }],
    ['stale by the host’s clock', live, 4500, { canShow: true, notice: /out of date/ }],
    ['expired by the host’s clock', live, 9500, { canShow: false, notice: /Waiting/ }],
    [
      'reconnecting',
      { ...live, status: 'connecting' },
      0,
      { canShow: true, notice: /Reconnecting/ }
    ],
    [
      'an older host',
      { status: 'unavailable', reason: 'unsupported_host' },
      0,
      { canShow: false, notice: /Update Quirky on the computer/ }
    ],
    [
      'no access',
      { status: 'closed', reason: 'revoked' },
      0,
      { canShow: false, notice: /isn’t sharing/ }
    ]
  ] satisfies [string, PairedResourceState, number, { notice: RegExp | null; canShow: boolean }][])(
    '%s',
    (_name, state, now, { notice, canShow }) => {
      const described = describeFollowing(state, now, t)
      expect(described.canShow).toBe(canShow)
      expect(described.notice).toEqual(notice && expect.stringMatching(notice))
    }
  )
})
