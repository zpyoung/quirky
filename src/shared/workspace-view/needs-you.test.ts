import { describe, expect, it } from 'vitest'
import { needsYouReasons, toNeedsYouEntry, type NeedsYouFacts } from './needs-you'

const QUIET: NeedsYouFacts = {
  hasPermissionRequest: false,
  hasPendingAsk: false,
  isUnread: false,
  errored: false
}

describe('needsYouReasons', () => {
  it('names each reason a worktree needs the user', () => {
    expect(
      needsYouReasons({
        ...QUIET,
        hasPermissionRequest: true,
        isUnread: true,
        unreadSource: 'agent',
        checksFailing: true
      })
    ).toEqual(['waiting', 'unread', 'checks-failing'])
  })

  it('counts a waiting tier or a pending ask without a permission request', () => {
    expect(needsYouReasons({ ...QUIET, smartTier: 'needs-you' })).toEqual(['waiting'])
    expect(needsYouReasons({ ...QUIET, hasPendingAsk: true })).toEqual(['waiting'])
  })

  it('leaves a bell-raised unread out', () => {
    expect(needsYouReasons({ ...QUIET, isUnread: true, unreadSource: 'bell' })).toEqual([])
  })

  it('counts an unread from the user or from a host that does not report a source', () => {
    expect(needsYouReasons({ ...QUIET, isUnread: true, unreadSource: 'user' })).toEqual(['unread'])
    expect(needsYouReasons({ ...QUIET, isUnread: true })).toEqual(['unread'])
    expect(needsYouReasons({ ...QUIET, isUnread: true, unreadSource: null })).toEqual(['unread'])
  })

  it('reads unknown check status as nothing and failing checks as a reason', () => {
    expect(needsYouReasons({ ...QUIET, checksFailing: undefined })).toEqual([])
    expect(needsYouReasons({ ...QUIET, checksFailing: false })).toEqual([])
    expect(needsYouReasons({ ...QUIET, checksFailing: true })).toEqual(['checks-failing'])
  })

  it('does not count a read worktree whose source is stale', () => {
    expect(needsYouReasons({ ...QUIET, unreadSource: 'agent' })).toEqual([])
  })
})

describe('toNeedsYouEntry', () => {
  it('carries the errored flag only for members', () => {
    expect(toNeedsYouEntry({ ...QUIET, errored: true })).toBeNull()
    expect(toNeedsYouEntry({ ...QUIET, hasPendingAsk: true, errored: true })).toEqual({
      reasons: ['waiting'],
      errored: true
    })
  })
})
