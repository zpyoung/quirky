import { Settings } from 'lucide-react'
import { describe, expect, it } from 'vitest'
import type { SettingsNavSection } from '@/lib/settings-navigation-types'
import {
  buildSettingsSearchResults,
  getSettingsSearchTitleMatchRanges,
  rankSettingsSearchResults
} from './settings-search-results'

const SECTIONS: SettingsNavSection[] = [
  {
    id: 'general',
    group: 'setup',
    title: 'General',
    description: 'Workspace defaults and updates.',
    icon: Settings,
    searchEntries: [
      { title: 'Minimap', description: 'Show a minimap in the editor.' },
      { title: 'Check for updates', keywords: ['release'] }
    ]
  },
  {
    id: 'appearance',
    group: 'interface',
    title: 'Appearance',
    description: 'Theme and layout.',
    icon: Settings,
    searchEntries: [
      { title: 'Theme', targetSectionId: 'appearance-theme' },
      { title: 'Appearance' }
    ]
  }
]

describe('settings-search-results', () => {
  it('builds one result per unique title per section and resolves target ids', () => {
    const results = buildSettingsSearchResults(SECTIONS, (_section, entry) =>
      entry.title === 'Minimap' ? 'general-editor-minimap' : undefined
    )

    expect(
      results.map((result) => [result.section.id, result.entry.title, result.targetId])
    ).toEqual([
      ['general', 'General', 'general'],
      ['general', 'Minimap', 'general-editor-minimap'],
      ['general', 'Check for updates', 'settings-title:Check for updates'],
      ['appearance', 'Appearance', 'appearance'],
      ['appearance', 'Theme', 'appearance-theme']
    ])
  })

  it('ranks pane titles above setting titles and returns empty for blank queries', () => {
    const results = buildSettingsSearchResults(SECTIONS, () => undefined)
    expect(rankSettingsSearchResults('   ', results)).toEqual([])
    expect(rankSettingsSearchResults('theme', results).map((r) => r.entry.title)).toEqual([
      'Theme',
      'Appearance'
    ])
  })

  it('marks the same text the ranking fold matched, including dotted capital I', () => {
    expect(getSettingsSearchTitleMatchRanges('İstanbul', 'stan')).toEqual([{ start: 1, end: 5 }])
    expect(getSettingsSearchTitleMatchRanges('İstanbul', 'İst')).toEqual([{ start: 0, end: 3 }])
    expect(getSettingsSearchTitleMatchRanges('Line height', 'İ')).toEqual([{ start: 1, end: 2 }])
    expect(getSettingsSearchTitleMatchRanges('Theme', 'update')).toEqual([])
  })
})
