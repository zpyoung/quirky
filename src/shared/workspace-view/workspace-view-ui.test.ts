import { describe, expect, it } from 'vitest'
import { DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS } from '../fork-workspace-view-filters/workspace-view-activity-filters'
import {
  normalizePendingTagCatalogOps,
  normalizeSavedWorkspaceViews,
  normalizeWorkspaceTagFilter,
  normalizeWorkspaceViewSections,
  omitUiFieldsUnsupportedByOlderHost,
  PENDING_TAG_OP_MAX_AGE_MS,
  SAVED_VIEW_NAME_MAX,
  SavedWorkspaceViewParam
} from './workspace-view-ui'

describe('normalizeSavedWorkspaceViews', () => {
  it('keeps a valid view and fills every missing field with its default', () => {
    expect(
      normalizeSavedWorkspaceViews([
        { id: 'v1', name: '  Release 2.4  ', starred: true, filters: { tags: ['Release-2.4'] } }
      ])
    ).toEqual([
      expect.objectContaining({
        id: 'v1',
        name: 'Release 2.4',
        starred: true,
        groupBy: 'repo',
        sortBy: 'recent',
        filters: expect.objectContaining({
          tags: ['release-2.4'],
          filterRepoIds: [],
          visibleHostIds: null
        })
      })
    ])
  })

  it('drops views without an id or name, duplicate ids and the id reserved for All', () => {
    expect(
      normalizeSavedWorkspaceViews([
        { id: '', name: 'No id' },
        { id: 'v1' },
        { id: 'v1', name: 'First' },
        { id: 'v1', name: 'Second' },
        { id: 'all', name: 'Impostor' },
        'not a view'
      ]).map((view) => view.name)
    ).toEqual(['First'])
  })

  it('caps the name and falls back from an unknown grouping or sort', () => {
    const [view] = normalizeSavedWorkspaceViews([
      { id: 'v', name: 'x'.repeat(SAVED_VIEW_NAME_MAX + 10), groupBy: 'galaxy', sortBy: 'tag' }
    ])
    expect(view.name).toHaveLength(SAVED_VIEW_NAME_MAX)
    expect([view.groupBy, view.sortBy]).toEqual(['repo', 'recent'])
  })

  it('fills the activity group with defaults for a view that has none', () => {
    expect(normalizeSavedWorkspaceViews([{ id: 'v', name: 'Old' }])[0].activityFilters).toEqual(
      DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS
    )
  })

  it('derives a Live only window from a legacy hide-sleeping view', () => {
    const [view] = normalizeSavedWorkspaceViews([
      { id: 'v', name: 'Old', filters: { hideSleepingWorkspaces: true } }
    ])
    expect(view.activityFilters?.activityWindow).toBe('live-only')
    expect(view.filters.hideSleepingWorkspaces).toBe(true)
  })

  it('keeps a stored activity group and lets its window win over a conflicting hide-sleeping', () => {
    const [view] = normalizeSavedWorkspaceViews([
      {
        id: 'v',
        name: 'Stale',
        filters: { hideSleepingWorkspaces: true },
        activityFilters: {
          ...DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
          activityWindow: 'week',
          hideArchivedWorkspaces: false
        }
      }
    ])
    expect(view.activityFilters).toEqual({
      ...DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
      activityWindow: 'week',
      hideArchivedWorkspaces: false
    })
    expect(view.filters.hideSleepingWorkspaces).toBe(false)
  })

  it('reads a stored tag grouping', () => {
    expect(
      normalizeSavedWorkspaceViews([{ id: 'v', name: 'By tag', groupBy: 'tag' }])[0].groupBy
    ).toBe('tag')
  })
})

describe('SavedWorkspaceViewParam', () => {
  const view = normalizeSavedWorkspaceViews([{ id: 'v', name: 'View' }])[0]

  it('accepts a view with the activity group or without it', () => {
    expect(SavedWorkspaceViewParam.safeParse(view).success).toBe(true)
    const { activityFilters: _omitted, ...withoutGroup } = view
    expect(SavedWorkspaceViewParam.safeParse(withoutGroup).success).toBe(true)
  })

  it('rejects a partial or unknown-keyed activity group', () => {
    expect(
      SavedWorkspaceViewParam.safeParse({ ...view, activityFilters: { activityWindow: 'week' } })
        .success
    ).toBe(false)
    expect(
      SavedWorkspaceViewParam.safeParse({
        ...view,
        activityFilters: { ...DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS, extra: true }
      }).success
    ).toBe(false)
  })
})

describe('normalizeWorkspaceViewSections', () => {
  it('keeps the first entry per view in order and drops what it cannot read', () => {
    const urgent = { viewId: 'v1', name: 'Urgent' }
    const docs = { viewId: 'v2', name: 'Docs' }
    expect(
      normalizeWorkspaceViewSections([urgent, docs, { viewId: 'v1', name: 'Again' }, { name: 'x' }])
    ).toEqual([urgent, docs])
    expect(normalizeWorkspaceViewSections(undefined)).toEqual([])
  })
})

describe('normalizeWorkspaceTagFilter', () => {
  it('keeps distinct normalized names in first-seen order', () => {
    expect(normalizeWorkspaceTagFilter(['Urgent', ' urgent ', 'Docs', '', 3])).toEqual([
      'urgent',
      'docs'
    ])
    expect(normalizeWorkspaceTagFilter('urgent')).toEqual([])
  })
})

describe('normalizePendingTagCatalogOps', () => {
  const now = 1_000_000_000_000
  it('drops ops older than 30 days and malformed ones', () => {
    const fresh = { op: 'rename' as const, name: 'a', newName: 'b', at: now - 1000 }
    const stale = { op: 'delete' as const, name: 'c', at: now - PENDING_TAG_OP_MAX_AGE_MS - 1 }
    expect(
      normalizePendingTagCatalogOps([fresh, stale, { op: 'explode', name: 'd', at: now }], now)
    ).toEqual([fresh])
  })
})

describe('omitUiFieldsUnsupportedByOlderHost', () => {
  const update = {
    sidebarWidth: 280,
    savedWorkspaceViews: [],
    workspaceTagFilter: ['urgent'],
    hiddenBuiltinViews: ['needs-you'],
    groupBy: 'tag'
  }

  it('strips the tag-era keys and a tag grouping for a host without tag support', () => {
    expect(omitUiFieldsUnsupportedByOlderHost(update, false)).toEqual({ sidebarWidth: 280 })
  })

  it('keeps every other grouping for an older host', () => {
    expect(omitUiFieldsUnsupportedByOlderHost({ groupBy: 'repo' }, false)).toEqual({
      groupBy: 'repo'
    })
  })

  it('filters tags out of the card properties for an older host and keeps the rest in order', () => {
    expect(
      omitUiFieldsUnsupportedByOlderHost(
        { worktreeCardProperties: ['status', 'tags', 'comment'] },
        false
      )
    ).toEqual({ worktreeCardProperties: ['status', 'comment'] })
  })

  it('sends everything to a host that advertises tags', () => {
    expect(omitUiFieldsUnsupportedByOlderHost(update, true)).toEqual(update)
  })

  it('drops the per-workspace mute map for a host without the mute capability', () => {
    const withMute = { sidebarWidth: 280, notificationsMutedByWorktree: { wt: true } }
    expect(omitUiFieldsUnsupportedByOlderHost(withMute, true, true, false)).toEqual({
      sidebarWidth: 280
    })
    expect(omitUiFieldsUnsupportedByOlderHost(withMute, true, true, true)).toEqual(withMute)
  })

  it('drops the section list for a host without the sections capability', () => {
    const withSections = { sidebarWidth: 280, workspaceViewSections: [{ viewId: 'a', name: 'A' }] }
    expect(omitUiFieldsUnsupportedByOlderHost(withSections, true, true, true, false)).toEqual({
      sidebarWidth: 280
    })
    expect(omitUiFieldsUnsupportedByOlderHost(withSections, true)).toEqual(withSections)
  })

  describe('activity filters', () => {
    const group = { ...DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS, activityWindow: 'week' as const }
    const views = [{ id: 'a', name: 'A', activityFilters: group, groupBy: 'repo' }, { id: 'b' }]
    const withViews = { sidebarWidth: 280, savedWorkspaceViews: views }

    it('strips the group from each view when only the activity capability is missing', () => {
      expect(omitUiFieldsUnsupportedByOlderHost(withViews, true, false)).toEqual({
        sidebarWidth: 280,
        savedWorkspaceViews: [{ id: 'a', name: 'A', groupBy: 'repo' }, { id: 'b' }]
      })
    })

    it('keeps the group by default and when the host supports it', () => {
      expect(omitUiFieldsUnsupportedByOlderHost(withViews, true)).toEqual(withViews)
      expect(omitUiFieldsUnsupportedByOlderHost(withViews, true, true)).toEqual(withViews)
    })

    it('still drops saved views entirely for a host without tags support', () => {
      expect(omitUiFieldsUnsupportedByOlderHost(withViews, false, false)).toEqual({
        sidebarWidth: 280
      })
    })

    it('leaves an update with no saved views untouched', () => {
      expect(omitUiFieldsUnsupportedByOlderHost({ sidebarWidth: 280 }, true, false)).toEqual({
        sidebarWidth: 280
      })
    })
  })
})
