import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTestStore } from '../../../store/slices/store-test-helpers'
import {
  ALL_WORKSPACE_VIEW_ID,
  BUILTIN_NEEDS_YOU_VIEW_ID
} from '../../../../../shared/workspace-view/workspace-view-ui'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../../shared/workspace-view/workspace-row-filters'
import { DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS } from '../../../../../shared/fork-workspace-view-filters/workspace-view-activity-filters'
import {
  resolveWindowSidebarFilterStateFromState,
  resolveWindowWorkspaceViewFromState
} from './workspace-view-window-resolution'
import { useWorkspaceViewWindowStore } from './workspace-view-window-store'

let store: ReturnType<typeof createTestStore>

function setActiveView(activeViewId: string): void {
  useWorkspaceViewWindowStore.setState({ activeViewId, drafts: {}, showArchived: false })
}

beforeEach(() => {
  store = createTestStore()
  store.setState({
    savedWorkspaceViews: [
      {
        id: 'view-1',
        name: 'Saved',
        starred: false,
        filters: {
          ...NO_WORKSPACE_ROW_FILTERS,
          hideAutomationGeneratedWorkspaces: true,
          filterRepoIds: ['repo-a'],
          tags: ['urgent']
        },
        activityFilters: {
          ...DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
          activityWindow: 'week',
          hideCompletedReviewWorkspaces: true,
          hideArchivedWorkspaces: false
        },
        groupBy: 'none',
        sortBy: 'recent',
        createdAt: 0
      }
    ]
  })
})

afterEach(() => {
  setActiveView(ALL_WORKSPACE_VIEW_ID)
})

describe('resolveWindowSidebarFilterStateFromState', () => {
  it('lays a saved view’s filters and activity group over empty globals', () => {
    setActiveView('view-1')

    const resolved = resolveWindowSidebarFilterStateFromState(store.getState())

    expect(resolved).toMatchObject({
      hideAutomationGeneratedWorkspaces: true,
      filterRepoIds: ['repo-a'],
      workspaceTagFilter: ['urgent'],
      workspaceActivityWindow: 'week',
      hideCompletedReviewWorkspaces: true,
      hidePassingCheckWorkspaces: false,
      showArchivedWorkspaces: true,
      onlyWorktreeKeys: null
    })
  })

  it('passes the store’s values through on All', () => {
    store.setState({
      hideCliCreatedWorkspaces: true,
      showSleepingWorkspaces: false,
      workspaceActivityWindow: 'month',
      hidePassingCheckWorkspaces: true
    })

    const resolved = resolveWindowSidebarFilterStateFromState(store.getState())

    expect(resolved).toMatchObject({
      hideCliCreatedWorkspaces: true,
      showSleepingWorkspaces: false,
      workspaceActivityWindow: 'month',
      hidePassingCheckWorkspaces: true,
      showArchivedWorkspaces: false,
      onlyWorktreeKeys: null
    })
  })

  it('gives Needs you the defaults and its membership keys', () => {
    store.setState({ hideCliCreatedWorkspaces: true, workspaceActivityWindow: 'week' })
    setActiveView(BUILTIN_NEEDS_YOU_VIEW_ID)

    const resolved = resolveWindowSidebarFilterStateFromState(store.getState())

    expect(resolved).toMatchObject({
      hideCliCreatedWorkspaces: false,
      showSleepingWorkspaces: true,
      filterRepoIds: [],
      workspaceActivityWindow: 'all',
      hideCompletedReviewWorkspaces: false
    })
    expect(resolved.onlyWorktreeKeys).toBeInstanceOf(Set)
  })
})

describe('resolveWindowWorkspaceViewFromState', () => {
  it('keeps the persisted state beside the view being shown', () => {
    store.setState({ hideCliCreatedWorkspaces: true })
    setActiveView('view-1')

    const view = resolveWindowWorkspaceViewFromState(store.getState())

    expect(view.viewId).toBe('view-1')
    expect(view.kind).toBe('saved')
    expect(view.persisted.filters.hideCliCreatedWorkspaces).toBe(true)
  })

  it('falls back to All when the window points at a deleted view', () => {
    setActiveView('gone')

    expect(resolveWindowWorkspaceViewFromState(store.getState()).kind).toBe('all')
  })
})
