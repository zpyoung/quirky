import { describe, expect, it } from 'vitest'
import {
  DEFAULT_WORKTREE_CARD_PROPERTIES,
  getWorktreeCardDetails
} from '../../../src/shared/worktree/card-properties'
import { phoneCardNames, phoneCardRow, phoneCardSections } from '../test-support/phone-card-list'
import { DEFAULT_TITLE_LINE_HEIGHT, fitPhoneCards } from './auto-card-layout-fit'
import type { Section } from './workspace-list-types'
import { getWorktreeRowIdentity } from './worktree-host-row-identity'

const details = getWorktreeCardDetails(DEFAULT_WORKTREE_CARD_PROPERTIES, {
  compactWorktreeCards: false,
  newCardStyle: false
})

const NOTHING_MEASURED = { compact: new Map(), expanded: new Map(), headers: new Map() }

function fit(sections: Section[], overrides: Partial<Parameters<typeof fitPhoneCards>[0]> = {}) {
  return phoneCardNames(
    fitPhoneCards({
      sections,
      details,
      agentActivityDisplayMode: 'compact',
      titleLineHeight: DEFAULT_TITLE_LINE_HEIGHT,
      measured: NOTHING_MEASURED,
      viewportHeight: PHONE,
      ...overrides
    })
  )
}

// List heights left on each screen, as docs/quirk/specs/2026-12-02-worktree-enhancements/phone-auto-card-layout.md counts them.
const SMALL_PHONE = 480
const PHONE = 575
const LANDSCAPE = 205
const TABLET = 1000
const LARGE_TEXT = DEFAULT_TITLE_LINE_HEIGHT * 1.5

describe('the phone Auto layout on the evaluated screens', () => {
  it.each([
    ['a small phone', SMALL_PHONE, DEFAULT_TITLE_LINE_HEIGHT, [6, 5, 3, 0, 0]],
    ['a phone', PHONE, DEFAULT_TITLE_LINE_HEIGHT, [6, 8, 6, 3, 0]],
    ['a phone with text at 150%', PHONE, LARGE_TEXT, [6, 4, 2, 0, 0]],
    ['a phone in landscape', LANDSCAPE, DEFAULT_TITLE_LINE_HEIGHT, [0, 0, 0, 0, 0]],
    ['a tablet', TABLET, DEFAULT_TITLE_LINE_HEIGHT, [6, 8, 10, 12, 14]]
  ])(
    'expands this many of 6, 8, 10, 12 and 18 cards on %s',
    (_screen, viewportHeight, titleLineHeight, expected) => {
      expect(
        [6, 8, 10, 12, 18].map(
          (count) => fit(phoneCardSections(count), { viewportHeight, titleLineHeight }).length
        )
      ).toEqual(expected)
    }
  )

  it('expands the selected card, then the ones that need you, then working, then list order', () => {
    expect(fit(phoneCardSections(8))).toEqual(['w3', 'w0', 'w5', 'w1', 'w4', 'w2', 'w6', 'w7'])
  })
})

describe('the heights the phone fits with', () => {
  it('trusts a measured card and header over the estimates', () => {
    const sections = phoneCardSections(8)
    const selected = getWorktreeRowIdentity(sections[0]!.data[3]!)
    // Compact total 333; the selected card alone would then pass the 551 the phone has.
    const measured = {
      ...NOTHING_MEASURED,
      compact: new Map([[selected, 37]]),
      expanded: new Map([[selected, 400]])
    }
    expect(fit(sections, { measured })).toEqual([])
    expect(
      fit(sections, { measured: { ...NOTHING_MEASURED, headers: new Map([['repo:repo-1', 400]]) } })
    ).toEqual([])
  })

  it('ignores the last height of a header that no longer draws anything', () => {
    const untitled = [{ key: 'all', title: '', data: [phoneCardRow('a')] }]
    expect(
      fit(untitled, { measured: { ...NOTHING_MEASURED, headers: new Map([['all', 900]]) } })
    ).toEqual(['a'])
  })

  it('leaves room for workspaces still being created', () => {
    const [section] = phoneCardSections(8)
    const creating = Array.from({ length: 4 }, (_, index) => ({
      key: `creating-${index}`,
      repoName: 'quirky'
    }))
    expect(fit([{ ...section!, pendingCreations: creating }])).toEqual([])
  })

  it('fits folder workspaces beside git ones', () => {
    const folder = phoneCardRow('notes', { workspaceKind: 'folder-workspace', branch: '' })
    expect(fit([{ key: 'all', title: '', data: [folder, phoneCardRow('a')] }])).toEqual([
      'notes',
      'a'
    ])
  })
})
