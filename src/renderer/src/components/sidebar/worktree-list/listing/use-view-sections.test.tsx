// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { useAllWorktrees, useRepoMap } from '@/store/selectors'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspace-worktree'
import type { ProjectGroup } from '../../../../../../shared/project-group-types'
import type { Repo } from '../../../../../../shared/repo-types'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../../../shared/workspace-view/workspace-row-filters'
import type { SavedWorkspaceView } from '../../../../../../shared/workspace-view/workspace-view-ui'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  makeFolderWorkspace,
  makeRepo,
  makeWorktree
} from '../../../worktree-jump-palette-test-fixtures'
import { useTagCatalogStore } from '../../worktree-tags/tag-catalog-store'
import { useSidebarViewSections } from './use-view-sections'

const initialState = useAppStore.getInitialState()

const localRepo: Repo = { ...makeRepo(), projectGroupId: 'group-1' }
const remoteRepo: Repo = {
  ...makeRepo(),
  id: 'repo-remote',
  path: '/repos/remote',
  executionHostId: 'ssh:box'
}
const group: ProjectGroup = {
  id: 'group-1',
  name: 'Clients',
  parentPath: '/tmp',
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
}
const urgentView: SavedWorkspaceView = {
  id: 'urgent',
  name: 'Urgent',
  starred: false,
  filters: { ...NO_WORKSPACE_ROW_FILTERS, tags: ['urgent'] },
  groupBy: 'none',
  sortBy: 'recent',
  createdAt: 0
}

const fix = makeWorktree('fix', 'Fix', { tags: ['Urgent'], manualOrder: 7 })
const docs = makeWorktree('docs', 'Docs', { tags: [], manualOrder: 3 })
function remoteWorktree(tags: string[]): Worktree {
  return makeWorktree('remote', 'Remote', { repoId: remoteRepo.id, hostId: 'ssh:box', tags })
}

function setWorktrees(local: Worktree[], remote: Worktree[]): void {
  useAppStore.setState({ worktreesByRepo: { [localRepo.id]: local, [remoteRepo.id]: remote } })
}

function listTags(...names: string[]): void {
  useTagCatalogStore.setState({
    tagsByHost: { local: names.map((name) => ({ name, color: null, createdAt: 0 })) }
  })
}

function renderSections(enabled = true) {
  return renderHook(() =>
    useSidebarViewSections({
      enabled,
      worktrees: useAllWorktrees(),
      repoMap: useRepoMap(),
      folderWorkspaces: useAppStore((s) => s.folderWorkspaces),
      projectGroups: useAppStore((s) => s.projectGroups),
      defaultHostId: 'local'
    })
  ).result
}

const FIX = getWorktreeHostIdentity(fix)
const DOCS = getWorktreeHostIdentity(docs)
const REMOTE = getWorktreeHostIdentity(remoteWorktree([]))

describe('useSidebarViewSections', () => {
  beforeEach(() => {
    useAppStore.setState(initialState, true)
    useAppStore.setState({
      repos: [localRepo, remoteRepo],
      projectGroups: [group],
      savedWorkspaceViews: [urgentView],
      workspaceViewSections: [{ viewId: 'urgent', name: 'Urgent' }]
    })
    setWorktrees([fix, docs], [])
    listTags('Urgent')
  })

  afterEach(() => {
    cleanup()
    useAppStore.setState(initialState, true)
    useTagCatalogStore.setState({ tagsByHost: {} })
  })

  const members = (result: ReturnType<typeof renderSections>) => [
    ...result.current[0].memberIdentities
  ]

  it('follows a tag edit and leaves each worktree in its group and order', () => {
    const result = renderSections()
    expect(members(result)).toEqual([FIX])

    const local = [
      { ...fix, tags: [] },
      { ...docs, tags: ['urgent'] }
    ]
    act(() => setWorktrees(local, []))

    expect(members(result)).toEqual([DOCS])
    const state = useAppStore.getState()
    expect(state.worktreesByRepo[localRepo.id]).toBe(local)
    expect(state.repos).toEqual([localRepo, remoteRepo])
    expect(state.projectGroups).toEqual([group])
  })

  it('takes in what a remote host changed while it was away', () => {
    setWorktrees([fix, docs], [remoteWorktree([])])
    const result = renderSections()
    expect(members(result)).toEqual([FIX])

    act(() => setWorktrees([fix, docs], []))
    expect(members(result)).toEqual([FIX])

    act(() => setWorktrees([fix, docs], [remoteWorktree(['URGENT'])]))
    expect(members(result)).toEqual([FIX, REMOTE])
  })

  it('matches a tag the project group carries, folder workspaces included', () => {
    const folder = makeFolderWorkspace()
    const result = renderSections()
    act(() =>
      useAppStore.setState({
        projectGroups: [{ ...group, tags: ['Urgent'] }],
        folderWorkspaces: [folder]
      })
    )
    expect(members(result)).toEqual([FIX, DOCS, getFolderWorkspaceHostIdentity(folder)])
  })

  it('says a deleted tag is gone and matches nothing by it', () => {
    const result = renderSections()
    act(() => {
      setWorktrees([{ ...fix, tags: [] }, docs], [])
      listTags('Docs')
    })
    expect(result.current[0]).toMatchObject({
      label: 'Urgent',
      problem: { kind: 'tags-deleted', tags: ['urgent'] }
    })
    expect(members(result)).toEqual([])
  })

  it('never calls a tag deleted while a paired host that may list it is away', () => {
    useAppStore.setState({
      runtimeEnvironments: [
        {
          id: 'laptop',
          name: 'Laptop',
          createdAt: 1,
          updatedAt: 1,
          lastUsedAt: null,
          runtimeId: null,
          endpoints: [
            {
              id: 'laptop-ws',
              kind: 'websocket',
              label: 'WebSocket',
              endpoint: 'ws://127.0.0.1:1'
            }
          ],
          preferredEndpointId: 'laptop-ws'
        }
      ],
      runtimeStatusByEnvironmentId: new Map([['laptop', { status: null, checkedAt: 1 }]])
    })
    listTags('Docs')
    expect(renderSections().current[0].problem).toBeNull()
  })

  it('hands back the same sections when a change leaves membership alone', () => {
    const result = renderSections()
    const before = result.current
    act(() => setWorktrees([{ ...fix, displayName: 'Renamed' }, docs], []))
    expect(result.current).toBe(before)
  })

  it('lists none off All', () => {
    expect(renderSections(false).current).toEqual([])
  })
})
