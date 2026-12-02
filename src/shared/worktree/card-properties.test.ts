import { describe, expect, it } from 'vitest'
import {
  getWorktreeCardDetails,
  getWorktreeCardModeProperties,
  getWorktreeCardModeUpdates,
  isDefaultedCompactWorktreeCardProperties,
  normalizeWorktreeCardProperties,
  resolveWorktreeCardLayout
} from './card-properties'

describe('worktree card properties', () => {
  it('normalizes fixed and legacy properties while preserving selected properties', () => {
    expect(normalizeWorktreeCardProperties(['ci', 'branch', 'pr', 'automation', 'unread'])).toEqual(
      ['status', 'unread', 'ci', 'branch', 'pr', 'automation']
    )
  })

  it('returns combined mode update payloads', () => {
    expect(getWorktreeCardModeUpdates('Compact')).toEqual({
      settings: { compactWorktreeCards: true },
      ui: {
        worktreeCardProperties: getWorktreeCardModeProperties('Compact'),
        _worktreeCardModeDefaulted: true
      }
    })
  })

  it('recognizes only exact defaulted Compact presets', () => {
    expect(isDefaultedCompactWorktreeCardProperties(['status'])).toBe(true)
    expect(isDefaultedCompactWorktreeCardProperties(['status', 'unread'])).toBe(true)
    expect(isDefaultedCompactWorktreeCardProperties(['status', 'tags'])).toBe(true)
    expect(isDefaultedCompactWorktreeCardProperties(['status', 'unread', 'tags'])).toBe(true)
    expect(isDefaultedCompactWorktreeCardProperties(['status', 'automation'])).toBe(true)
    expect(isDefaultedCompactWorktreeCardProperties(['status', 'unread', 'automation'])).toBe(true)
    expect(isDefaultedCompactWorktreeCardProperties(['automation', 'status'])).toBe(false)
    expect(isDefaultedCompactWorktreeCardProperties(['status', 'automation', 'pr'])).toBe(false)
  })
})

describe('getWorktreeCardDetails', () => {
  it('hides tag chips unless the Tags property is chosen, in any layout', () => {
    for (const compactWorktreeCards of [false, true]) {
      expect(
        getWorktreeCardDetails(['status'], { compactWorktreeCards, newCardStyle: false }).tags
      ).toBe(false)
      expect(
        getWorktreeCardDetails(['status', 'tags'], { compactWorktreeCards, newCardStyle: false })
          .tags
      ).toBe(true)
    }
  })

  it('shows each chosen property, and compact cards leave out the host and agent rows', () => {
    const chosen = ['pr', 'host', 'inline-agents'] as const
    expect(
      getWorktreeCardDetails(chosen, { compactWorktreeCards: false, newCardStyle: false })
    ).toMatchObject({
      compactCards: false,
      repoInTitle: false,
      metaRow: true,
      pr: true,
      host: true,
      inlineAgents: true,
      comment: false
    })
    expect(
      getWorktreeCardDetails(chosen, { compactWorktreeCards: true, newCardStyle: false })
    ).toMatchObject({
      compactCards: true,
      repoInTitle: true,
      metaRow: false,
      pr: true,
      host: false,
      inlineAgents: false
    })
  })

  it('lets the new card style override the Compact layout', () => {
    expect(
      getWorktreeCardDetails(['host', 'inline-agents'], {
        compactWorktreeCards: true,
        newCardStyle: true
      })
    ).toMatchObject({
      compactCards: false,
      // The new card style keeps a meta row but uses the title chip for the repo.
      repoInTitle: true,
      metaRow: true,
      host: true,
      inlineAgents: true
    })
  })

  it('lets Auto compact one card while the setting stays detailed', () => {
    const settings = { compactWorktreeCards: false, newCardStyle: false }
    expect(
      getWorktreeCardDetails(['inline-agents'], { ...settings, compactCard: true })
    ).toMatchObject({
      compactCards: true,
      inlineAgents: false
    })
    expect(
      getWorktreeCardDetails(['inline-agents'], { ...settings, compactCard: false })
    ).toMatchObject({
      compactCards: false,
      inlineAgents: true
    })
  })
})

describe('resolveWorktreeCardLayout', () => {
  it('keeps compact decided by the flag an older client or the phone writes', () => {
    expect(
      resolveWorktreeCardLayout({ compactWorktreeCards: true, worktreeCardLayout: 'auto' })
    ).toBe('compact')
    expect(resolveWorktreeCardLayout({ compactWorktreeCards: false })).toBe('detailed')
    expect(
      resolveWorktreeCardLayout({ compactWorktreeCards: false, worktreeCardLayout: 'auto' })
    ).toBe('auto')
  })
})
