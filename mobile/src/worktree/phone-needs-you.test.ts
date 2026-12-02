import { describe, expect, it } from 'vitest'
import {
  countNeedsYouRows,
  narrowSectionsToNeedsYou,
  phoneNeedsYouReasons
} from './phone-needs-you'
import type { Section, Worktree } from './workspace-list-types'

function row(overrides: Partial<Worktree> = {}): Worktree {
  return {
    worktreeId: 'wt',
    repoId: 'r',
    repo: 'quirky',
    branch: 'main',
    displayName: 'wt',
    path: '/tmp/wt',
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null,
    ...overrides
  }
}

describe('the phone Needs you rows', () => {
  it('gives a reason for waiting, unread and failing checks', () => {
    expect(phoneNeedsYouReasons(row({ smartTier: 'needs-you' }))).toEqual(['waiting'])
    expect(phoneNeedsYouReasons(row({ unread: true, unreadSource: 'agent' }))).toEqual(['unread'])
    expect(
      phoneNeedsYouReasons(row({ linkedPR: { number: 1, state: 'open', checksStatus: 'failure' } }))
    ).toEqual(['checks-failing'])
  })

  it('never counts a bell-only unread, and counts one from a host that sends no source', () => {
    expect(phoneNeedsYouReasons(row({ unread: true, unreadSource: 'bell' }))).toEqual([])
    expect(phoneNeedsYouReasons(row({ unread: true }))).toEqual(['unread'])
  })

  it('reads a row without check status as unknown, not failing', () => {
    expect(phoneNeedsYouReasons(row({ linkedPR: { number: 1, state: 'open' } }))).toEqual([])
  })

  it('counts and lists only rows that need the user, each with its reasons, and drops empty sections', () => {
    const rows = [
      row({ worktreeId: 'a', smartTier: 'needs-you' }),
      row({ worktreeId: 'b' }),
      row({ worktreeId: 'c', unread: true, isArchived: true })
    ]
    expect(countNeedsYouRows(rows)).toBe(1)
    const sections: Section[] = [
      { key: 's1', title: 'One', data: [rows[0], rows[1]] },
      { key: 's2', title: 'Two', data: [rows[1], rows[2]] }
    ]
    const narrowed = narrowSectionsToNeedsYou(sections)
    expect(narrowed.map((section) => section.key)).toEqual(['s1'])
    expect(narrowed[0]?.data).toMatchObject([{ worktreeId: 'a', needsYouReasons: ['waiting'] }])
  })
})
