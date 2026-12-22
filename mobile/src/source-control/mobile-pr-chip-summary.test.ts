import { describe, it, expect } from 'vitest'
import type { PRCheckDetail } from '../../../src/shared/github/check-types'
import type { PRComment } from '../../../src/shared/github/comment-types'
import type { PRInfo } from '../../../src/shared/github/pull-request-types'
import type { PrSidebarState } from '../session/mobile-pr-sidebar-state'
import { buildMobilePrChipSummary, countUnresolvedReviewThreads } from './mobile-pr-chip-summary'

function pr(overrides: Partial<PRInfo> = {}): PRInfo {
  return {
    number: 7701,
    title: 'Make center split more visible',
    state: 'open',
    url: 'https://example.test/pr/7701',
    checksStatus: 'success',
    updatedAt: '2026-07-07T00:00:00Z',
    mergeable: 'MERGEABLE',
    ...overrides
  }
}

function check(
  conclusion: PRCheckDetail['conclusion'],
  status: PRCheckDetail['status'] = 'completed'
): PRCheckDetail {
  return { name: `check-${conclusion}-${status}`, status, conclusion, url: null }
}

function ready(prInfo: PRInfo, checks: PRCheckDetail[]): PrSidebarState {
  return { kind: 'ready', data: { pr: prInfo, checks, details: null, checksError: null } }
}

describe('buildMobilePrChipSummary', () => {
  it('maps non-ready states', () => {
    expect(buildMobilePrChipSummary({ kind: 'hidden' })).toEqual({ kind: 'loading' })
    expect(buildMobilePrChipSummary({ kind: 'loading' })).toEqual({ kind: 'loading' })
    expect(buildMobilePrChipSummary({ kind: 'none' })).toEqual({ kind: 'none' })
    expect(buildMobilePrChipSummary({ kind: 'error', message: 'net' })).toEqual({
      kind: 'unavailable',
      message: 'net'
    })
    expect(buildMobilePrChipSummary({ kind: 'blocked', message: 'auth' })).toEqual({
      kind: 'unavailable',
      message: 'auth'
    })
  })

  it('surfaces the PR number and state badge', () => {
    expect(
      buildMobilePrChipSummary(ready(pr({ state: 'draft' }), [check('success')]))
    ).toMatchObject({ kind: 'ready', number: 7701, stateLabel: 'Draft' })
  })

  function readySummary(prInfo: PRInfo, checks: PRCheckDetail[], commentCount?: number) {
    const summary = buildMobilePrChipSummary(ready(prInfo, checks), commentCount)
    if (summary.kind !== 'ready') {
      throw new Error('expected ready')
    }
    return summary
  }

  it.each<[string, PRCheckDetail[], Record<string, string>]>([
    [
      // A skipped job is a deliberate "not applicable", as desktop counts it.
      'rolls up passed checks as passed/total, counting skipped as passed',
      [check('success'), check('success'), check('skipped')],
      { kind: 'passed', text: '3/3', token: 'statusGreen' }
    ],
    [
      'treats a merge-blocking action_required gate as waiting, not passing',
      [check('success'), check('action_required')],
      { kind: 'running', text: '1 running', token: 'statusAmber' }
    ],
    [
      'distinguishes checks that resolved to nothing actionable from having no checks',
      [check('neutral')],
      { kind: 'none', text: 'Unresolved checks', token: 'textSecondary' }
    ],
    [
      'prefers failing over running and passing',
      [check('success'), check('failure'), check(null, 'in_progress')],
      { kind: 'failing', text: '1 failing', token: 'statusRed' }
    ],
    [
      'shows running when nothing has failed yet',
      [check('success'), check(null, 'queued')],
      { kind: 'running', text: '1 running', token: 'statusAmber' }
    ],
    [
      'reports no checks when the list is empty',
      [],
      { kind: 'none', text: 'No checks', token: 'textSecondary' }
    ]
  ])('%s', (_name, checks, rollup) => {
    expect(readySummary(pr(), checks).rollup).toEqual(rollup)
  })

  it('lets a merge conflict win over green checks', () => {
    const summary = readySummary(pr({ mergeable: 'CONFLICTING' }), [check('success')])
    expect(summary.rollup.kind).toBe('conflict')
  })

  it('passes through the unresolved comment count', () => {
    expect(readySummary(pr(), [check('success')], 3).commentCount).toBe(3)
  })
})

describe('countUnresolvedReviewThreads', () => {
  function comment(overrides: Partial<PRComment>): PRComment {
    return {
      id: 1,
      author: 'octocat',
      authorAvatarUrl: '',
      body: 'x',
      createdAt: '2026-07-07T00:00:00Z',
      url: '',
      ...overrides
    }
  }

  it('returns null when details have not loaded', () => {
    expect(countUnresolvedReviewThreads(null)).toBeNull()
    expect(countUnresolvedReviewThreads(undefined)).toBeNull()
  })

  it('counts each unresolved thread once and ignores resolved threads', () => {
    const comments = [
      comment({ id: 1, threadId: 't1', isResolved: false }),
      comment({ id: 2, threadId: 't1', isResolved: false }),
      comment({ id: 3, threadId: 't2', isResolved: true }),
      comment({ id: 4, threadId: 't3' }),
      comment({ id: 5 })
    ]
    expect(countUnresolvedReviewThreads(comments)).toBe(2)
  })
})
