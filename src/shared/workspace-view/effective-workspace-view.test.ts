import { describe, expect, it } from 'vitest'
import { resolveEffectiveWorkspaceView } from './effective-workspace-view'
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

  it('falls back to All for a view that no longer exists', () => {
    expect(resolveEffectiveWorkspaceView('gone', PERSISTED, {})).toMatchObject({
      viewId: 'all',
      kind: 'all'
    })
  })
})
