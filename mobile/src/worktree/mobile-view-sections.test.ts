import { describe, expect, it } from 'vitest'
import { getViewSectionKey } from '../../../src/shared/sidebar-list/group-keys'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../src/shared/workspace-view/workspace-row-filters'
import type { SavedWorkspaceView } from '../../../src/shared/workspace-view/workspace-view-ui'
import { resolveMobileViewSections } from './mobile-view-sections'
import { mobileWorktree } from './mobile-worktree-row.test-fixture'
import { buildSections, type Worktree } from './workspace-list-sections'

function view(id: string, tags: string[]): SavedWorkspaceView {
  return {
    id,
    name: id,
    starred: false,
    filters: { ...NO_WORKSPACE_ROW_FILTERS, tags },
    groupBy: 'none',
    sortBy: 'recent',
    createdAt: 0
  }
}

const phoneView = {
  activeViewId: 'all',
  savedViews: [view('urgent', ['urgent']), view('release', ['release'])],
  viewSections: [
    { viewId: 'urgent', name: 'urgent' },
    { viewId: 'release', name: 'release' },
    { viewId: 'gone', name: 'Old view' }
  ]
}

const rows: Worktree[] = [
  mobileWorktree({
    worktreeId: 'folder:f',
    displayName: 'a folder',
    workspaceKind: 'folder-workspace',
    tags: ['urgent']
  }),
  mobileWorktree({ worktreeId: 'both', displayName: 'both', tags: ['Urgent', 'release'] }),
  mobileWorktree({ worktreeId: 'plain', displayName: 'plain', tags: [] })
]

function outline(activeViewId = 'all', search = '') {
  const viewSections = resolveMobileViewSections({ ...phoneView, activeViewId }, rows, new Map())
  return buildSections(
    rows,
    'name',
    NO_WORKSPACE_ROW_FILTERS,
    search,
    'none',
    new Set(),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    viewSections
  ).map((section) => [section.key, section.note ?? null, section.data.map((row) => row.worktreeId)])
}

const all = ['all', null, ['both', 'plain', 'folder:f']]

describe('saved-view sections on the phone', () => {
  it("lists the desktop's sections on All and keeps every row in its own place", () => {
    expect(outline()).toEqual([
      [getViewSectionKey('urgent'), null, ['both', 'folder:f']],
      [getViewSectionKey('release'), null, ['both']],
      [getViewSectionKey('gone'), 'View deleted', []],
      all
    ])
  })

  it('shows none while another view fills the list', () => {
    expect(outline('urgent')).toEqual([all])
  })

  it('drops the sections a search empties', () => {
    expect(outline('all', 'folder')).toEqual([
      [getViewSectionKey('urgent'), null, ['folder:f']],
      ['all', null, ['folder:f']]
    ])
  })

  it('says an empty section has no matches', () => {
    const viewSections = resolveMobileViewSections(phoneView, [rows[2]], new Map())
    expect(viewSections[0].memberIdentities.size).toBe(0)
    const [urgent] = buildSections(
      [rows[2]],
      'name',
      NO_WORKSPACE_ROW_FILTERS,
      '',
      'none',
      new Set(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      viewSections
    )
    expect(urgent).toMatchObject({ title: 'urgent', note: 'No matches', data: [] })
  })

  it('matches a same-id row only on the host whose copy has the tag', () => {
    const twins = [
      mobileWorktree({ worktreeId: 'same', hostId: 'local', tags: [] }),
      mobileWorktree({ worktreeId: 'same', hostId: 'ssh:box', tags: ['urgent'] })
    ]
    const [urgent] = resolveMobileViewSections(phoneView, twins, new Map())
    expect([...urgent.memberIdentities]).toEqual(['ssh:box|same'])
  })
})
