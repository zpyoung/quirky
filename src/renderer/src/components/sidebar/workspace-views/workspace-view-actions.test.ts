import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
  type WorkspaceViewActivityFilters
} from '../../../../../shared/fork-workspace-view-filters/workspace-view-activity-filters'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../../shared/workspace-view/workspace-row-filters'
import type {
  SavedWorkspaceView,
  WorkspaceViewSection
} from '../../../../../shared/workspace-view/workspace-view-ui'

const store = vi.hoisted(() => ({
  patches: new Array<unknown>(),
  clearSidebarFilters: vi.fn(),
  setSavedWorkspaceViews: vi.fn(),
  savedViews: new Array<SavedWorkspaceView>(),
  sections: new Array<WorkspaceViewSection>()
}))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      savedWorkspaceViews: store.savedViews,
      setSavedWorkspaceViews: store.setSavedWorkspaceViews,
      workspaceViewSections: store.sections,
      setWorkspaceViewSections: (sections: WorkspaceViewSection[]) => {
        store.sections = sections
      }
    })
  }
}))
vi.mock('@/lib/browser-uuid', () => ({ createBrowserUuid: () => 'id' }))
vi.mock('../sidebar-filter-actions', () => ({
  applySidebarFilterPatch: (_store: unknown, patch: unknown) => store.patches.push(patch),
  clearSidebarFilters: store.clearSidebarFilters,
  selectSidebarFilterState: vi.fn()
}))

import {
  clearOneWindowViewFilter,
  clearWindowViewFilters,
  deleteSavedView,
  removeViewSection,
  renameSavedView,
  revertWindowView,
  saveWindowViewAsNew,
  showSavedViewAsSection
} from './workspace-view-actions'
import { useWorkspaceViewWindowStore } from './workspace-view-window-store'

const activityFilters: WorkspaceViewActivityFilters = {
  activityWindow: 'week',
  activityCustomDays: 14,
  hideCompletedReviewWorkspaces: true,
  hidePassingCheckWorkspaces: false,
  hideArchivedWorkspaces: false
}

beforeEach(() => {
  store.patches.length = 0
  store.clearSidebarFilters.mockClear()
  store.setSavedWorkspaceViews.mockClear()
  store.savedViews = []
  store.sections = []
  useWorkspaceViewWindowStore.setState({ activeViewId: 'all', drafts: {}, showArchived: false })
})

describe('clearing one filter', () => {
  const filters = { ...NO_WORKSPACE_ROW_FILTERS, hideCliCreatedWorkspaces: true, tags: ['x'] }

  it('resets only that filter on All', () => {
    clearOneWindowViewFilter(
      {
        kind: 'all',
        viewId: 'all',
        filters,
        activityFilters,
        groupBy: 'none',
        sortBy: 'recent'
      },
      'hideCliCreatedWorkspaces'
    )
    expect(store.patches).toEqual([{ hideCliCreatedWorkspaces: false }])
  })

  it('keeps the other filters and the activity group in a saved view draft', () => {
    clearOneWindowViewFilter(
      { kind: 'saved', viewId: 'v1', filters, activityFilters, groupBy: 'none', sortBy: 'recent' },
      'hideCliCreatedWorkspaces'
    )
    expect(useWorkspaceViewWindowStore.getState().drafts['v1']).toMatchObject({
      filters: { ...filters, hideCliCreatedWorkspaces: false },
      activityFilters
    })
  })

  it('takes a saved view off Live only when its hide-sleeping filter is reset', () => {
    clearOneWindowViewFilter(
      {
        kind: 'saved',
        viewId: 'v1',
        filters: { ...filters, hideSleepingWorkspaces: true },
        activityFilters: { ...activityFilters, activityWindow: 'live-only' },
        groupBy: 'none',
        sortBy: 'recent'
      },
      'hideSleepingWorkspaces'
    )
    const draft = useWorkspaceViewWindowStore.getState().drafts['v1']
    expect(draft?.filters?.hideSleepingWorkspaces).toBe(false)
    expect(draft?.activityFilters).toEqual({ ...activityFilters, activityWindow: 'all' })
  })
})

describe('clearing every filter', () => {
  it('resets a saved view draft to no row filters and the default activity group', () => {
    clearWindowViewFilters({
      kind: 'saved',
      viewId: 'v1',
      filters: { ...NO_WORKSPACE_ROW_FILTERS, hideCliCreatedWorkspaces: true },
      activityFilters,
      groupBy: 'none',
      sortBy: 'recent'
    })
    expect(useWorkspaceViewWindowStore.getState().drafts['v1']).toEqual({
      filters: NO_WORKSPACE_ROW_FILTERS,
      activityFilters: DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
      groupBy: 'none',
      sortBy: 'recent'
    })
  })

  it('hides archived again on All after clearing the sidebar filters', () => {
    useWorkspaceViewWindowStore.setState({ showArchived: true })
    clearWindowViewFilters({
      kind: 'all',
      viewId: 'all',
      filters: NO_WORKSPACE_ROW_FILTERS,
      activityFilters,
      groupBy: 'none',
      sortBy: 'recent'
    })
    expect(store.clearSidebarFilters).toHaveBeenCalledTimes(1)
    expect(useWorkspaceViewWindowStore.getState().showArchived).toBe(false)
  })

  it('leaves Needs you alone', () => {
    useWorkspaceViewWindowStore.setState({ showArchived: true })
    clearWindowViewFilters({
      kind: 'needs-you',
      viewId: 'needs-you',
      filters: NO_WORKSPACE_ROW_FILTERS,
      activityFilters: DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
      groupBy: 'none',
      sortBy: 'recent'
    })
    expect(store.clearSidebarFilters).not.toHaveBeenCalled()
    expect(useWorkspaceViewWindowStore.getState().showArchived).toBe(true)
  })
})

describe('reverting the window view', () => {
  it('drops a saved view draft', () => {
    useWorkspaceViewWindowStore.getState().setDraft('v1', { activityFilters })
    revertWindowView({
      kind: 'saved',
      viewId: 'v1',
      filters: NO_WORKSPACE_ROW_FILTERS,
      activityFilters,
      groupBy: 'none',
      sortBy: 'recent'
    })
    expect(useWorkspaceViewWindowStore.getState().drafts['v1']).toBeUndefined()
  })

  it('clears All, archived included', () => {
    useWorkspaceViewWindowStore.setState({ showArchived: true })
    revertWindowView({
      kind: 'all',
      viewId: 'all',
      filters: NO_WORKSPACE_ROW_FILTERS,
      activityFilters,
      groupBy: 'none',
      sortBy: 'recent'
    })
    expect(store.clearSidebarFilters).toHaveBeenCalledTimes(1)
    expect(useWorkspaceViewWindowStore.getState().showArchived).toBe(false)
  })
})

describe('saving as a new view', () => {
  it('moves All’s activity group into the view and resets All', () => {
    useWorkspaceViewWindowStore.setState({ showArchived: true })
    const saved = saveWindowViewAsNew(
      {
        kind: 'all',
        viewId: 'all',
        filters: NO_WORKSPACE_ROW_FILTERS,
        activityFilters,
        groupBy: 'none',
        sortBy: 'recent'
      },
      'Weekly',
      false
    )
    expect(saved?.activityFilters).toEqual(activityFilters)
    expect(store.setSavedWorkspaceViews).toHaveBeenCalledWith([saved])
    expect(store.clearSidebarFilters).toHaveBeenCalledTimes(1)
    expect(useWorkspaceViewWindowStore.getState().showArchived).toBe(false)
    expect(useWorkspaceViewWindowStore.getState().activeViewId).toBe(saved?.id)
  })

  it('mirrors a Live only window into the hide-sleeping row filter', () => {
    const saved = saveWindowViewAsNew(
      {
        kind: 'all',
        viewId: 'all',
        filters: NO_WORKSPACE_ROW_FILTERS,
        activityFilters: { ...activityFilters, activityWindow: 'live-only' },
        groupBy: 'none',
        sortBy: 'recent'
      },
      'Live',
      false
    )
    expect(saved?.filters.hideSleepingWorkspaces).toBe(true)
  })
})

describe('sections on All', () => {
  const view = (id: string, name: string): SavedWorkspaceView => ({
    id,
    name,
    starred: false,
    filters: NO_WORKSPACE_ROW_FILTERS,
    groupBy: 'none',
    sortBy: 'recent',
    createdAt: 0
  })

  beforeEach(() => {
    store.savedViews = [view('v1', 'Urgent'), view('v2', 'Docs')]
  })

  it('lists views in the order they were added, each once, without opening one', () => {
    showSavedViewAsSection('v2')
    showSavedViewAsSection('v1')
    showSavedViewAsSection('v2')
    showSavedViewAsSection('gone')

    expect(store.sections).toEqual([
      { viewId: 'v2', name: 'Docs' },
      { viewId: 'v1', name: 'Urgent' }
    ])
    expect(useWorkspaceViewWindowStore.getState().activeViewId).toBe('all')
  })

  it('removes a section and leaves its view saved', () => {
    store.sections = [
      { viewId: 'v1', name: 'Urgent' },
      { viewId: 'v2', name: 'Docs' }
    ]
    removeViewSection('v1')

    expect(store.sections).toEqual([{ viewId: 'v2', name: 'Docs' }])
    expect(store.setSavedWorkspaceViews).not.toHaveBeenCalled()
  })

  it('keeps the section of a deleted view under the name it was last renamed to', () => {
    showSavedViewAsSection('v1')
    renameSavedView('v1', ' On fire ')
    expect(store.sections).toEqual([{ viewId: 'v1', name: 'On fire' }])

    store.savedViews = [view('v1', 'Renamed elsewhere')]
    deleteSavedView('v1')
    expect(store.sections).toEqual([{ viewId: 'v1', name: 'Renamed elsewhere' }])
  })
})
