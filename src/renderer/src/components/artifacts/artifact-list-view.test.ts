import { describe, expect, it } from 'vitest'
import type { LocalArtifact } from '../../../../shared/local-artifacts'
import {
  DEFAULT_ARTIFACT_SORT,
  EMPTY_ARTIFACT_FILTER,
  filterArtifacts,
  nextArtifactSort,
  sortArtifacts
} from './artifact-list-view'

const NOW = new Date(2026, 11, 9, 12).getTime()
const DAY = 86_400_000
const items: LocalArtifact[] = [
  {
    entry: 'ten.artifact',
    revision: '1',
    name: 'Report 10.html',
    type: 'report',
    size: 80,
    updatedAt: NOW - DAY,
    expiresAt: NOW
  },
  {
    entry: 'two.artifact',
    revision: '1',
    name: 'Report 2.html',
    type: 'report',
    size: 120,
    updatedAt: NOW,
    expiresAt: NOW + 7 * DAY
  },
  {
    entry: 'notes.md',
    revision: '1',
    name: 'Notes.md',
    type: 'Markdown',
    size: 8,
    updatedAt: NOW,
    expiresAt: null
  },
  {
    entry: 'extra.artifact',
    revision: '1',
    name: 'Other report.html',
    type: 'report',
    size: 4,
    updatedAt: NOW,
    expiresAt: NOW + 7 * DAY + 1
  }
]

describe('artifact list view', () => {
  it('intersects search, type, and date filters without counting the expiry boundary twice', () => {
    expect(
      filterArtifacts(
        items,
        { types: ['report'], updated: 'today', expires: 'week' },
        ' REPORT ',
        NOW,
        'en'
      ).map((item) => item.entry)
    ).toEqual(['two.artifact'])
    expect(
      filterArtifacts(items, { ...EMPTY_ARTIFACT_FILTER, expires: 'expired' }, '', NOW, 'en').map(
        (item) => item.entry
      )
    ).toEqual(['ten.artifact'])
    expect(
      filterArtifacts(
        items,
        { ...EMPTY_ARTIFACT_FILTER, expires: 'never' },
        'markdown',
        NOW,
        'en'
      ).map((item) => item.entry)
    ).toEqual(['notes.md'])
  })

  it('sorts names naturally and keeps no-expiry rows last even in descending order', () => {
    const byName = nextArtifactSort(DEFAULT_ARTIFACT_SORT, 'name')
    expect(sortArtifacts(items, byName, 'en').map((item) => item.name)).toEqual([
      'Notes.md',
      'Other report.html',
      'Report 2.html',
      'Report 10.html'
    ])
    const byExpiry = nextArtifactSort(byName, 'expiresAt')
    const descending = nextArtifactSort(byExpiry, 'expiresAt')
    expect(sortArtifacts(items, descending, 'en').map((item) => item.entry)).toEqual([
      'extra.artifact',
      'two.artifact',
      'ten.artifact',
      'notes.md'
    ])
    expect(nextArtifactSort(descending, 'expiresAt')).toEqual(DEFAULT_ARTIFACT_SORT)
  })
})
