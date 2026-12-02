import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../../shared/workspace-view/workspace-row-filters'

const store = vi.hoisted(() => ({ patches: new Array<unknown>() }))

vi.mock('@/store', () => ({ useAppStore: { getState: () => ({}) } }))
vi.mock('@/lib/browser-uuid', () => ({ createBrowserUuid: () => 'id' }))
vi.mock('../sidebar-filter-actions', () => ({
  applySidebarFilterPatch: (_store: unknown, patch: unknown) => store.patches.push(patch),
  clearSidebarFilters: vi.fn(),
  selectSidebarFilterState: vi.fn()
}))

import { clearOneWindowViewFilter } from './workspace-view-actions'
import { useWorkspaceViewWindowStore } from './workspace-view-window-store'

beforeEach(() => {
  store.patches.length = 0
})

describe('clearing one filter', () => {
  const filters = { ...NO_WORKSPACE_ROW_FILTERS, hideCliCreatedWorkspaces: true, tags: ['x'] }

  it('resets only that filter on All', () => {
    clearOneWindowViewFilter(
      { kind: 'all', viewId: 'all', filters, groupBy: 'none', sortBy: 'recent' },
      'hideCliCreatedWorkspaces'
    )
    expect(store.patches).toEqual([{ hideCliCreatedWorkspaces: false }])
  })

  it('keeps the other filters in a saved view draft', () => {
    clearOneWindowViewFilter(
      { kind: 'saved', viewId: 'v1', filters, groupBy: 'none', sortBy: 'recent' },
      'hideCliCreatedWorkspaces'
    )
    expect(useWorkspaceViewWindowStore.getState().drafts['v1']?.filters).toEqual({
      ...filters,
      hideCliCreatedWorkspaces: false
    })
  })
})
