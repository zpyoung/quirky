import type { MatchRange } from '@/lib/worktree-palette-search'
import type { SettingsNavSection } from '@/lib/settings-navigation-types'
import {
  foldSettingsSearchText,
  getSettingsSectionSearchEntries,
  normalizeSettingsSearchQuery,
  rankSettingsSearchItems,
  type SettingsSearchEntry
} from './settings-search'
import { getSettingsTitleTargetId } from './settings-target-highlight'

export const SETTINGS_SEARCH_RESULT_LIMIT = 50

export type SettingsSearchResult = {
  key: string
  section: SettingsNavSection
  entry: SettingsSearchEntry
  isPane: boolean
  targetId: string
}

export function buildSettingsSearchResults(
  sections: readonly SettingsNavSection[],
  resolveAnchorId: (section: SettingsNavSection, entry: SettingsSearchEntry) => string | undefined
): SettingsSearchResult[] {
  const results: SettingsSearchResult[] = []
  for (const section of sections) {
    const seenTitles = new Set<string>()
    getSettingsSectionSearchEntries(section).forEach((entry, index) => {
      if (seenTitles.has(entry.title)) {
        return
      }
      seenTitles.add(entry.title)
      const isPane = index === 0
      results.push({
        key: `${section.id}\u0000${entry.title}`,
        section,
        entry,
        isPane,
        targetId: isPane
          ? section.id
          : (entry.targetSectionId ??
            resolveAnchorId(section, entry) ??
            getSettingsTitleTargetId(entry.title))
      })
    })
  }
  return results
}

export function rankSettingsSearchResults(
  query: string,
  results: readonly SettingsSearchResult[]
): SettingsSearchResult[] {
  if (normalizeSettingsSearchQuery(query) === '') {
    return []
  }
  return rankSettingsSearchItems(
    query,
    results,
    (result) => result.entry,
    (result) => ({ firstEntryIsPane: result.isPane })
  ).map(({ item }) => item)
}

export function getSettingsSearchTitleMatchRanges(title: string, query: string): MatchRange[] {
  const needle = normalizeSettingsSearchQuery(query)
  if (needle === '') {
    return []
  }
  let folded = ''
  const originalStarts: number[] = []
  const originalEnds: number[] = []
  let offset = 0
  for (const char of title) {
    const chunk = foldSettingsSearchText(char)
    for (let i = 0; i < chunk.length; i += 1) {
      originalStarts.push(offset)
      originalEnds.push(offset + char.length)
    }
    folded += chunk
    offset += char.length
  }
  const start = folded.indexOf(needle)
  if (start === -1) {
    return []
  }
  return [{ start: originalStarts[start], end: originalEnds[start + needle.length - 1] }]
}
