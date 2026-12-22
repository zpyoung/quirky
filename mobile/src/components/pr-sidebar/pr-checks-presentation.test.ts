import { describe, expect, it } from 'vitest'
import type { PRCheckDetail } from '../../../../src/shared/github/check-types'
import {
  checkOutcome,
  firstFailingCheckKey,
  getPRReviewerRows,
  prCheckKey,
  prChecksSummaryLabel,
  prStateBadge,
  sortPRChecks,
  summarizePRChecks
} from './pr-checks-presentation'

function check(over: Partial<PRCheckDetail>): PRCheckDetail {
  return {
    name: 'ci',
    status: 'completed',
    conclusion: 'success',
    url: null,
    ...over
  }
}

describe('checkOutcome', () => {
  it.each([
    ['completed', null, 'neutral'],
    ['queued', null, 'pending'],
    ['in_progress', null, 'pending'],
    ['completed', 'failure', 'failure'],
    ['completed', 'cancelled', 'failure'],
    ['completed', 'timed_out', 'failure'],
    ['completed', 'action_required', 'pending'],
    ['completed', 'skipped', 'success'],
    ['completed', 'neutral', 'neutral']
  ] as const)('reads a %s check concluding %s as %s', (status, conclusion, outcome) => {
    expect(checkOutcome(check({ status, conclusion }))).toBe(outcome)
  })
})

describe('sortPRChecks', () => {
  it('orders failures first, then pending, then success', () => {
    const checks = [
      check({ name: 'ok', conclusion: 'success' }),
      check({ name: 'pending', status: 'in_progress', conclusion: null }),
      check({ name: 'broke', conclusion: 'failure' })
    ]
    expect(sortPRChecks(checks).map((c) => c.name)).toEqual(['broke', 'pending', 'ok'])
  })
  it('is stable within a bucket', () => {
    const checks = [
      check({ name: 'a', conclusion: 'failure' }),
      check({ name: 'b', conclusion: 'failure' })
    ]
    expect(sortPRChecks(checks).map((c) => c.name)).toEqual(['a', 'b'])
  })
})

describe('firstFailingCheckKey', () => {
  it('returns the key of the first failing check in the given order', () => {
    const checks = sortPRChecks([
      check({ name: 'ok', checkRunId: 1, conclusion: 'success' }),
      check({ name: 'broke', checkRunId: 2, conclusion: 'failure' }),
      check({ name: 'also-broke', checkRunId: 3, conclusion: 'cancelled' })
    ])
    expect(firstFailingCheckKey(checks)).toBe(prCheckKey(check({ checkRunId: 2 })))
  })
  it('returns null when nothing is failing', () => {
    expect(
      firstFailingCheckKey([
        check({ conclusion: 'success' }),
        check({ status: 'in_progress', conclusion: null })
      ])
    ).toBeNull()
  })
})

describe('summarizePRChecks', () => {
  it('returns a "No checks" summary for an empty list', () => {
    const summary = summarizePRChecks([])
    expect(summary.total).toBe(0)
    expect(summary.outcome).toBe('none')
    expect(summary.label).toBe('No checks')
  })
  it('reads the empty header as unavailable, not absent, when the checks read failed', () => {
    const summary = summarizePRChecks([])
    expect(prChecksSummaryLabel(summary, null)).toBe('No checks')
    expect(prChecksSummaryLabel(summary, 'The host sent a reply this app could not read')).toBe(
      'Checks unavailable'
    )
  })
  it('counts pass/pending/fail and reports worst-case outcome', () => {
    const summary = summarizePRChecks([
      check({ conclusion: 'success' }),
      check({ status: 'in_progress', conclusion: null }),
      check({ conclusion: 'failure' })
    ])
    expect(summary).toMatchObject({
      total: 3,
      passed: 1,
      pending: 1,
      failed: 1,
      outcome: 'failure'
    })
    expect(summary.label).toBe('1 failing · 1 pending · 1 passed')
  })
  it('reports pending when no failures but some pending', () => {
    const checks = [check({}), check({ status: 'queued', conclusion: null })]
    expect(summarizePRChecks(checks).outcome).toBe('pending')
  })
  it('reports success when all pass', () => {
    expect(summarizePRChecks([check({})]).outcome).toBe('success')
  })
  it('reports a neutral-only set as neutral with a labeled count (not empty success)', () => {
    const summary = summarizePRChecks([
      check({ conclusion: 'neutral' }),
      check({ conclusion: 'neutral' })
    ])
    expect(summary).toMatchObject({
      total: 2,
      passed: 0,
      pending: 0,
      failed: 0,
      outcome: 'neutral',
      label: '2 neutral'
    })
  })
  it('counts skipped as passed so the sidebar matches desktop and the tasks grid', () => {
    const summary = summarizePRChecks([check({}), check({}), check({ conclusion: 'skipped' })])
    expect(summary).toMatchObject({ total: 3, passed: 3, outcome: 'success', label: '3 passed' })
  })
})

describe('prCheckKey', () => {
  it('prefers checkRunId, then workflowRunId, then name', () => {
    expect(prCheckKey(check({ checkRunId: 5, workflowRunId: 9 }))).toBe('run:5')
    expect(prCheckKey(check({ workflowRunId: 9 }))).toBe('wf:9')
    expect(prCheckKey(check({ name: 'lint' }))).toBe('name:lint')
  })
})

describe('prStateBadge', () => {
  it.each([
    ['open', 'Open', 'statusGreen'],
    ['closed', 'Closed', 'statusRed'],
    ['merged', 'Merged', 'statusPurple'],
    ['draft', 'Draft', 'textSecondary']
  ] as const)('badges a %s PR like the workspace list', (state, label, token) => {
    expect(prStateBadge(state)).toEqual({ label, token })
  })
})

describe('getPRReviewerRows', () => {
  it('returns empty for no reviewers', () => {
    expect(getPRReviewerRows({})).toEqual([])
  })
  it('labels requested-only reviewers as Requested', () => {
    const rows = getPRReviewerRows({
      reviewRequests: [{ login: 'alice', name: 'Alice', avatarUrl: 'a' }]
    })
    expect(rows).toEqual([
      {
        login: 'alice',
        name: 'Alice',
        avatarUrl: 'a',
        stateLabel: 'Requested',
        token: 'statusAmber'
      }
    ])
  })
  it('maps latest-review states to labels', () => {
    const rows = getPRReviewerRows({
      latestReviews: [
        { login: 'bob', state: 'APPROVED' },
        { login: 'carol', state: 'CHANGES_REQUESTED' }
      ]
    })
    expect(rows.map((r) => [r.login, r.stateLabel, r.token])).toEqual([
      ['bob', 'Approved', 'statusGreen'],
      ['carol', 'Changes requested', 'statusRed']
    ])
  })
  it('dedupes a reviewer present in both requests and reviews (requested wins)', () => {
    const rows = getPRReviewerRows({
      reviewRequests: [{ login: 'alice', name: null, avatarUrl: '' }],
      latestReviews: [{ login: 'alice', state: 'APPROVED' }]
    })
    expect(rows).toHaveLength(1)
    expect(rows[0].stateLabel).toBe('Requested')
  })
})
