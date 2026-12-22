import { describe, expect, it, vi } from 'vitest'
import {
  createAutoSaveDelayDraftState,
  getGeneralPaneSearchEntries,
  getTabOrderControlSearchKeywords,
  updateAutoSaveDelayDraftState
} from './GeneralPane'
import { matchesSettingsSearch } from './settings-search'

vi.mock('@/store', () => ({
  useAppStore: () => {
    throw new Error('Pure settings helpers must not access the app store')
  }
}))

vi.mock('@/components/terminal-pane/TerminalPane', () => ({
  default: () => {
    throw new Error('This suite must not render a terminal pane')
  }
}))

describe('GeneralPane auto-save delay drafts', () => {
  it('keeps a committed draft tied to the current persisted source while settings save is pending', () => {
    const current = createAutoSaveDelayDraftState(1000)

    expect(updateAutoSaveDelayDraftState(current, 1000, '1500')).toEqual({
      sourceDelayMs: 1000,
      draft: '1500'
    })
  })

  it('reconciles stale draft state before applying a new draft value', () => {
    const stale = updateAutoSaveDelayDraftState(createAutoSaveDelayDraftState(1000), 1000, '1500')

    expect(updateAutoSaveDelayDraftState(stale, 1250, '1750')).toEqual({
      sourceDelayMs: 1250,
      draft: '1750'
    })
  })
})

describe('GeneralPane navigation search keywords', () => {
  it('keeps pinned-tab keywords out of the Tab Order control', () => {
    const keywords = getTabOrderControlSearchKeywords()

    expect(keywords).toContain('Tab Order')
    expect(keywords).toContain('recent')
    expect(keywords).not.toContain('pinned')
    expect(keywords).not.toContain('confirm')
    expect(keywords).not.toContain('close')
  })
})

describe('GeneralPane search entries', () => {
  it('includes the default project runtime setting', () => {
    const entries = getGeneralPaneSearchEntries()

    expect(matchesSettingsSearch('default project runtime', entries)).toBe(true)
    expect(matchesSettingsSearch('windows host', entries)).toBe(true)
    expect(matchesSettingsSearch('wsl', entries)).toBe(true)
  })

  it('includes file-editor word-wrap and horizontal-scroll keywords', () => {
    const entries = getGeneralPaneSearchEntries()

    expect(matchesSettingsSearch('editor word wrap', entries)).toBe(true)
    expect(matchesSettingsSearch('horizontal scroll', entries)).toBe(true)
  })

  it('includes rich Markdown spellcheck keywords', () => {
    const entries = getGeneralPaneSearchEntries()

    expect(matchesSettingsSearch('spellcheck', entries)).toBe(true)
    expect(matchesSettingsSearch('red underline', entries)).toBe(true)
  })

  it('makes the running-terminal confirmation setting searchable', () => {
    const entries = getGeneralPaneSearchEntries()

    expect(matchesSettingsSearch('running', entries)).toBe(true)
  })
})
