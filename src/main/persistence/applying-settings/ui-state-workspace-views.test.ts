import { describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/constants'
import type { PersistedState } from '../../../shared/persisted-state-types'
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
})
