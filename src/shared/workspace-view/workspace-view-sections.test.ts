import { describe, expect, it } from 'vitest'
import { NO_WORKSPACE_ROW_FILTERS } from './workspace-row-filters'
import { resolveWorkspaceViewSections } from './workspace-view-sections'
import type { SavedWorkspaceView } from './workspace-view-ui'

function view(id: string, tags: string[]): SavedWorkspaceView {
  return {
    id,
    name: `${id} now`,
    starred: false,
    filters: { ...NO_WORKSPACE_ROW_FILTERS, tags },
    groupBy: 'repo',
    sortBy: 'recent',
    createdAt: 1
  }
}

function resolve(savedViews: SavedWorkspaceView[], known: string[], tagCatalogLoaded = true) {
  return resolveWorkspaceViewSections({
    sections: [{ viewId: 'v1', name: 'v1 before' }],
    savedViews,
    knownTagKeys: new Set(known),
    tagCatalogLoaded
  })[0]
}

describe('resolveWorkspaceViewSections', () => {
  it('names a live section after its view, not after the name it was added with', () => {
    expect(resolve([view('v1', ['urgent'])], ['urgent'])).toMatchObject({
      label: 'v1 now',
      problem: null
    })
  })

  it('keeps a deleted view listed under its last name with nothing to match by', () => {
    expect(resolve([], [])).toEqual({
      viewId: 'v1',
      label: 'v1 before',
      filters: null,
      activityFilters: null,
      problem: { kind: 'view-deleted' }
    })
  })

  it('keeps filtering by a deleted tag, so the section empties instead of listing everything', () => {
    const resolved = resolve([view('v1', ['urgent'])], ['docs'])
    expect(resolved.filters?.tags).toEqual(['urgent'])
    expect(resolved.problem).toEqual({ kind: 'tags-deleted', tags: ['urgent'] })
  })

  it('does not call a tag deleted while a host has yet to list its tags', () => {
    expect(resolve([view('v1', ['urgent'])], [], false).problem).toBeNull()
  })
})
