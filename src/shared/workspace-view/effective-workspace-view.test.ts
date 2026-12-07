import { describe, expect, it } from 'vitest'
import { resolveEffectiveWorkspaceView } from './effective-workspace-view'
import { DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS } from '../fork-workspace-view-filters/workspace-view-activity-filters'
import { NO_WORKSPACE_ROW_FILTERS } from './workspace-row-filters'
import type { SavedWorkspaceView } from './workspace-view-ui'

const RELEASE_VIEW: SavedWorkspaceView = {
  id: 'release',
  name: 'Release 2.4',
  starred: true,
  filters: { ...NO_WORKSPACE_ROW_FILTERS, tags: ['release-2.4'] },
  groupBy: 'repo',
  sortBy: 'smart',
  createdAt: 1
}

const PERSISTED = {
  filters: NO_WORKSPACE_ROW_FILTERS,
  groupBy: 'tag' as const,
  sortBy: 'name' as const,
  savedViews: [RELEASE_VIEW]
}

describe('resolveEffectiveWorkspaceView', () => {
  it('shows the persisted fields on All and never offers Save', () => {
    const view = resolveEffectiveWorkspaceView('all', PERSISTED, {})
    expect(view).toMatchObject({
      kind: 'all',
      groupBy: 'tag',
      sortBy: 'name',
      isChanged: false,
      canSave: false
    })
  })

  it('counts only filters as a change on All', () => {
    const filtered = {
      ...PERSISTED,
      filters: { ...NO_WORKSPACE_ROW_FILTERS, tags: ['urgent'] }
    }
    expect(resolveEffectiveWorkspaceView('all', filtered, {})).toMatchObject({
      isChanged: true,
      canSave: false
    })
  })

  it('resolves All to the defaults when the persisted inputs carry no activity group', () => {
    expect(resolveEffectiveWorkspaceView('all', PERSISTED, {}).activityFilters).toEqual(
      DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS
    )
  })

  it('counts a time window alone as a change on All', () => {
    const windowed = {
      ...PERSISTED,
      activityFilters: {
        ...DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
        activityWindow: 'week' as const
      }
    }
    expect(resolveEffectiveWorkspaceView('all', windowed, {})).toMatchObject({
      activityFilters: windowed.activityFilters,
      isChanged: true,
      canSave: false
    })
  })

  it('counts showing archived alone as a change on All', () => {
    const archived = {
      ...PERSISTED,
      activityFilters: { ...DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS, hideArchivedWorkspaces: false }
    }
    expect(resolveEffectiveWorkspaceView('all', archived, {}).isChanged).toBe(true)
  })

  it('does not count Live only alone as an activity change on All', () => {
    const liveOnly = {
      ...PERSISTED,
      activityFilters: {
        ...DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
        activityWindow: 'live-only' as const
      }
    }
    expect(resolveEffectiveWorkspaceView('all', liveOnly, {}).isChanged).toBe(false)
  })

  it('gives a saved view without a stored group the one derived from its hide-sleeping filter', () => {
    const legacy: SavedWorkspaceView = {
      ...RELEASE_VIEW,
      id: 'legacy',
      filters: { ...NO_WORKSPACE_ROW_FILTERS, hideSleepingWorkspaces: true }
    }
    const resolved = resolveEffectiveWorkspaceView(
      'legacy',
      { ...PERSISTED, savedViews: [legacy] },
      {}
    )
    expect(resolved.activityFilters.activityWindow).toBe('live-only')
    expect(resolved.isChanged).toBe(false)
  })

  it('shows a saved view as stored until the window edits it', () => {
    expect(resolveEffectiveWorkspaceView('release', PERSISTED, {})).toMatchObject({
      kind: 'saved',
      groupBy: 'repo',
      sortBy: 'smart',
      isChanged: false,
      canSave: false
    })
  })

  it('overlays a draft and flags it only while it differs from the stored view', () => {
    const edited = resolveEffectiveWorkspaceView('release', PERSISTED, {
      release: { filters: { ...RELEASE_VIEW.filters, hideSleepingWorkspaces: true } }
    })
    expect(edited.isChanged).toBe(true)
    expect(edited.canSave).toBe(true)
    expect(edited.filters.hideSleepingWorkspaces).toBe(true)
    expect(edited.filters.tags).toEqual(['release-2.4'])

    const unchanged = resolveEffectiveWorkspaceView('release', PERSISTED, {
      release: { filters: { ...RELEASE_VIEW.filters }, groupBy: 'repo' }
    })
    expect(unchanged.isChanged).toBe(false)
  })

  it('flags a saved view as changed when only its draft activity group differs', () => {
    const stored: SavedWorkspaceView = {
      ...RELEASE_VIEW,
      activityFilters: DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS
    }
    const persisted = { ...PERSISTED, savedViews: [stored] }
    const edited = resolveEffectiveWorkspaceView('release', persisted, {
      release: {
        activityFilters: {
          ...DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
          hidePassingCheckWorkspaces: true
        }
      }
    })
    expect(edited.activityFilters.hidePassingCheckWorkspaces).toBe(true)
    expect(edited).toMatchObject({ isChanged: true, canSave: true })

    const same = resolveEffectiveWorkspaceView('release', persisted, {
      release: { activityFilters: { ...DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS } }
    })
    expect(same.isChanged).toBe(false)
  })

  it("ignores All's activity group inside a saved view", () => {
    const persisted = {
      ...PERSISTED,
      activityFilters: {
        ...DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
        activityWindow: 'today' as const
      }
    }
    const resolved = resolveEffectiveWorkspaceView('release', persisted, {})
    expect(resolved.activityFilters.activityWindow).toBe('all')
    expect(resolved.isChanged).toBe(false)
  })

  it("applies no filters on Needs you and takes All's group and sort", () => {
    const filtered = {
      ...PERSISTED,
      filters: { ...NO_WORKSPACE_ROW_FILTERS, tags: ['urgent'] }
    }
    expect(resolveEffectiveWorkspaceView('needs-you', filtered, {})).toMatchObject({
      kind: 'needs-you',
      filters: NO_WORKSPACE_ROW_FILTERS,
      groupBy: 'tag',
      sortBy: 'name',
      isChanged: false,
      canSave: false
    })
  })

  it('gives Needs you the default activity group whatever All holds', () => {
    const windowed = {
      ...PERSISTED,
      activityFilters: {
        ...DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
        activityWindow: 'week' as const,
        hideArchivedWorkspaces: false
      }
    }
    expect(resolveEffectiveWorkspaceView('needs-you', windowed, {})).toMatchObject({
      activityFilters: DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
      isChanged: false
    })
  })

  it('falls back to All for a view that no longer exists', () => {
    expect(resolveEffectiveWorkspaceView('gone', PERSISTED, {})).toMatchObject({
      viewId: 'all',
      kind: 'all'
    })
  })
})
