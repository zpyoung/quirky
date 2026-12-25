import { describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/constants'
import type { PersistedState } from '../../../shared/persisted-state-types'
import type { SavedWorkspaceView } from '../../../shared/workspace-view/workspace-view-ui'
import type { WorkspaceViewActivityFilters } from '../../../shared/fork-workspace-view-filters/workspace-view-activity-filters'
import { getPersistedUI } from './ui-state-read'
import { updatePersistedUI, type UIUpdateOperations } from './ui-state-update'

function operationsFor(state: PersistedState): UIUpdateOperations {
  return {
    state,
    removeRetainedBlob: vi.fn(),
    setActiveView: () => false,
    getUI: () => getPersistedUI(state, state.ui.activeView),
    scheduleSave: vi.fn(),
    notifyUIChanged: vi.fn()
  }
}

describe('workspace view UI state', () => {
  it('defaults every new key to empty and reads a tag grouping', () => {
    const state = getDefaultPersistedState('/home/test')
    expect(getPersistedUI(state, 'terminal')).toMatchObject({
      savedWorkspaceViews: [],
      workspaceTagFilter: [],
      hiddenBuiltinViews: [],
      workspaceViewSections: [],
      pendingTagCatalogOps: []
    })
    state.ui.groupBy = 'tag'
    expect(getPersistedUI(state, 'terminal').groupBy).toBe('tag')
  })

  it('stores an update and leaves the other new keys as they were', () => {
    const state = getDefaultPersistedState('/home/test')
    state.ui.workspaceTagFilter = ['urgent']
    const operations = operationsFor(state)

    updatePersistedUI(operations, {
      savedWorkspaceViews: [
        {
          id: 'v1',
          name: 'Release 2.4',
          starred: true,
          filters: {
            hideSleepingWorkspaces: false,
            hideDefaultBranchWorkspace: false,
            hideAutomationGeneratedWorkspaces: false,
            hideCliCreatedWorkspaces: false,
            hideDetachedHeadWorkspaces: false,
            hideWorkspacesFromOtherDevices: false,
            filterRepoIds: [],
            visibleHostIds: null,
            tags: ['release-2.4']
          },
          groupBy: 'tag',
          sortBy: 'smart',
          createdAt: 1
        }
      ],
      hiddenBuiltinViews: ['needs-you']
    })

    expect(state.ui.savedWorkspaceViews?.map((view) => view.name)).toEqual(['Release 2.4'])
    expect(state.ui.hiddenBuiltinViews).toEqual(['needs-you'])
    expect(state.ui.workspaceTagFilter).toEqual(['urgent'])
    expect(operations.scheduleSave).toHaveBeenCalled()
  })

  it('keeps the section list through an update from a client that predates it', () => {
    const state = getDefaultPersistedState('/home/test')
    const sections = [{ viewId: 'v1', name: 'Urgent' }]
    updatePersistedUI(operationsFor(state), { workspaceViewSections: sections })

    updatePersistedUI(operationsFor(state), { savedWorkspaceViews: [] })

    expect(getPersistedUI(state, 'terminal').workspaceViewSections).toEqual(sections)
  })

  it('drops a pending tag op older than 30 days when the next update arrives', () => {
    const state = getDefaultPersistedState('/home/test')
    const operations = operationsFor(state)
    updatePersistedUI(operations, {
      pendingTagCatalogOps: [
        { op: 'delete', name: 'old', at: 1 },
        { op: 'rename', name: 'a', newName: 'b', at: Date.now() }
      ]
    })
    expect(state.ui.pendingTagCatalogOps?.map((op) => op.name)).toEqual(['a'])
  })

  describe('saved-view activity filters from an older writer', () => {
    const storedGroup: WorkspaceViewActivityFilters = {
      activityWindow: 'week',
      activityCustomDays: 30,
      hideCompletedReviewWorkspaces: true,
      hidePassingCheckWorkspaces: false,
      hideArchivedWorkspaces: false
    }

    function savedView(
      id: string,
      activityFilters?: WorkspaceViewActivityFilters
    ): SavedWorkspaceView {
      return {
        id,
        name: id,
        starred: false,
        filters: {
          hideSleepingWorkspaces: false,
          hideDefaultBranchWorkspace: false,
          hideAutomationGeneratedWorkspaces: false,
          hideCliCreatedWorkspaces: false,
          hideDetachedHeadWorkspaces: false,
          hideWorkspacesFromOtherDevices: false,
          filterRepoIds: [],
          visibleHostIds: null,
          tags: []
        },
        ...(activityFilters ? { activityFilters } : {}),
        groupBy: 'repo',
        sortBy: 'recent',
        createdAt: 1
      }
    }

    function stateWithStoredViews(): PersistedState {
      const state = getDefaultPersistedState('/home/test')
      updatePersistedUI(operationsFor(state), {
        savedWorkspaceViews: [savedView('v1', storedGroup), savedView('v2', storedGroup)]
      })
      return state
    }

    it('keeps the stored group when the incoming view omits the key', () => {
      const state = stateWithStoredViews()

      updatePersistedUI(operationsFor(state), {
        savedWorkspaceViews: [{ ...savedView('v1'), name: 'Renamed' }]
      })

      expect(state.ui.savedWorkspaceViews).toHaveLength(1)
      expect(state.ui.savedWorkspaceViews?.[0]).toMatchObject({
        id: 'v1',
        name: 'Renamed',
        activityFilters: storedGroup
      })
    })

    it('replaces the stored group when the incoming view carries one', () => {
      const state = stateWithStoredViews()
      const replacement: WorkspaceViewActivityFilters = {
        ...storedGroup,
        activityWindow: 'today',
        hideArchivedWorkspaces: true
      }

      updatePersistedUI(operationsFor(state), {
        savedWorkspaceViews: [savedView('v1', replacement)]
      })

      expect(state.ui.savedWorkspaceViews?.[0]?.activityFilters).toEqual(replacement)
    })

    it('leaves a view with an unknown id at the defaults', () => {
      const state = stateWithStoredViews()

      updatePersistedUI(operationsFor(state), {
        savedWorkspaceViews: [savedView('v1'), savedView('v3')]
      })

      expect(state.ui.savedWorkspaceViews?.map((view) => view.id)).toEqual(['v1', 'v3'])
      expect(state.ui.savedWorkspaceViews?.[0]?.activityFilters).toEqual(storedGroup)
      expect(state.ui.savedWorkspaceViews?.[1]?.activityFilters).toEqual({
        activityWindow: 'all',
        activityCustomDays: 30,
        hideCompletedReviewWorkspaces: false,
        hidePassingCheckWorkspaces: false,
        hideArchivedWorkspaces: true
      })
    })

    it('keeps the stored list when the update carries no views', () => {
      const state = stateWithStoredViews()

      updatePersistedUI(operationsFor(state), { hiddenBuiltinViews: ['needs-you'] })

      expect(state.ui.savedWorkspaceViews?.map((view) => view.activityFilters)).toEqual([
        storedGroup,
        storedGroup
      ])
    })
  })
})
