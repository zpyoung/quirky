// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useAppStore } from '@/store'
import { useAllWorktrees, useRepoMap } from '@/store/selectors'
import { DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS } from '../../../../shared/fork-workspace-view-filters/workspace-view-activity-filters'
import { structuredAgentSessionPaneKey } from '../../../../shared/structured-agent-session-projection'
import type { Tab } from '../../../../shared/tab-types'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../../shared/workspace-view/workspace-row-filters'
import {
  ALL_WORKSPACE_VIEW_ID,
  BUILTIN_NEEDS_YOU_VIEW_ID,
  type SavedWorkspaceView
} from '../../../../shared/workspace-view/workspace-view-ui'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { WorktreeLineage } from '../../../../shared/worktree/lineage-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { makeRepo, makeWorktree } from '../worktree-jump-palette-test-fixtures'
import { useVisibleWorkspaceKanbanWorktreeIds } from './use-visible-workspace-kanban-worktree-ids'
import { useWorkspaceViewEditor } from './workspace-views/use-workspace-view-editor'
import {
  clearWindowViewFilters,
  deleteSavedView,
  renameSavedView,
  switchWorkspaceView
} from './workspace-views/workspace-view-actions'
import { useWorkspaceViewWindowStore } from './workspace-views/workspace-view-window-store'
import { useTagCatalogStore } from './worktree-tags/tag-catalog-store'
import { useSidebarWorktreeFilters } from './worktree-list/listing/use-filters'
import { useVisibleSidebarWorktrees } from './worktree-list/listing/use-visible-worktrees'

const initialState = useAppStore.getInitialState()
const repo = makeRepo()
const api = makeWorktree('api', 'API client', { tags: ['Backend'] })
const docs = makeWorktree('docs', 'Docs', { tags: ['Docs'], isUnread: true, unreadSource: 'agent' })
const cli = makeWorktree('cli', 'CLI', { tags: [] })
const archived = makeWorktree('archived', 'Old API', { tags: ['Backend'], isArchived: true })

const backendView: SavedWorkspaceView = {
  id: 'view-backend',
  name: 'Backend',
  starred: true,
  filters: { ...NO_WORKSPACE_ROW_FILTERS, tags: ['backend'] },
  activityFilters: DEFAULT_WORKSPACE_VIEW_ACTIVITY_FILTERS,
  groupBy: 'none',
  sortBy: 'recent',
  createdAt: 0
}

function listTags(...names: string[]): void {
  useTagCatalogStore.setState({
    tagsByHost: { local: names.map((name) => ({ name, color: null, createdAt: 0 })) }
  })
}

function seed(worktrees: Worktree[]): void {
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { [repo.id]: worktrees },
    showSleepingWorkspaces: true,
    workspaceActivityWindow: 'all',
    savedWorkspaceViews: [backendView]
  })
}

function useBoardAndSidebar() {
  const allWorktrees = useAllWorktrees()
  const repoMap = useRepoMap()
  const { filterState, view } = useSidebarWorktreeFilters()
  const editor = useWorkspaceViewEditor()
  const board = useVisibleWorkspaceKanbanWorktreeIds({
    allWorktrees,
    repoMap,
    filterState,
    sortBy: view.sortBy
  })
  const sidebar = useVisibleSidebarWorktrees({
    filterState,
    sortBy: view.sortBy,
    sortedIds: allWorktrees.map((worktree) => worktree.id),
    repoMap,
    worktreeLineageById: useAppStore((s) => s.worktreeLineageById),
    defaultHostId: 'local',
    agentSendTargetWorktreeId: null
  })
  return {
    view,
    editor,
    board: board.visibleWorktreeIds,
    sidebar: new Set(sidebar.visibleWorktrees.map(getWorktreeHostIdentity))
  }
}

const identities = (...worktrees: Worktree[]) => new Set(worktrees.map(getWorktreeHostIdentity))

function renderBoardAndSidebar() {
  const { result } = renderHook(useBoardAndSidebar)
  return {
    result,
    expectBoth: (...worktrees: Worktree[]): void => {
      expect(result.current.board).toEqual(identities(...worktrees))
      expect(result.current.sidebar).toEqual(result.current.board)
    }
  }
}

describe('useVisibleWorkspaceKanbanWorktreeIds', () => {
  beforeEach(() => {
    useAppStore.setState(initialState, true)
    useWorkspaceViewWindowStore.setState({
      activeViewId: ALL_WORKSPACE_VIEW_ID,
      drafts: {},
      showArchived: false
    })
    listTags('Backend', 'Docs')
  })

  afterEach(() => {
    cleanup()
    useAppStore.setState(initialState, true)
    useWorkspaceViewWindowStore.setState({ activeViewId: ALL_WORKSPACE_VIEW_ID, drafts: {} })
    useTagCatalogStore.setState({ tagsByHost: {} })
  })

  it('follows a saved view, its unsaved change, and clearing its filters', () => {
    seed([api, docs, cli, archived])
    const { result, expectBoth } = renderBoardAndSidebar()
    expectBoth(api, docs, cli)

    act(() => switchWorkspaceView(backendView.id))
    expectBoth(api)

    act(() => result.current.editor.patchFilters({ tags: ['docs'] }))
    expect(result.current.view.isChanged).toBe(true)
    expectBoth(docs)

    act(() => clearWindowViewFilters(result.current.view))
    expectBoth(api, docs, cli)
    expect(useAppStore.getState().savedWorkspaceViews).toEqual([backendView])
  })

  it('keeps a renamed view’s filter and returns to All when the view is deleted', () => {
    seed([api, docs, cli])
    act(() => switchWorkspaceView(backendView.id))
    const { expectBoth } = renderBoardAndSidebar()

    act(() => renameSavedView(backendView.id, 'Server work'))
    expectBoth(api)

    act(() => deleteSavedView(backendView.id))
    expectBoth(api, docs, cli)
  })

  it('keeps matching a tag whose casing was changed, and drops a filter on a deleted tag', () => {
    seed([api, docs, cli])
    act(() => switchWorkspaceView(backendView.id))
    const { result, expectBoth } = renderBoardAndSidebar()

    const recased = { ...api, tags: ['BackEnd'] }
    act(() => {
      listTags('BackEnd', 'Docs')
      useAppStore.setState({ worktreesByRepo: { [repo.id]: [recased, docs, cli] } })
    })
    expectBoth(recased)

    const untagged = { ...api, tags: [] }
    act(() => {
      listTags('Docs')
      useAppStore.setState({ worktreesByRepo: { [repo.id]: [untagged, docs, cli] } })
    })
    expect(result.current.view.deletedTags).toEqual(['backend'])
    expectBoth(untagged, docs, cli)
  })

  it('shows only waiting workspaces on Attention, and archived ones when the window asks', () => {
    seed([api, docs, cli, archived])
    const { result, expectBoth } = renderBoardAndSidebar()

    act(() => switchWorkspaceView(BUILTIN_NEEDS_YOU_VIEW_ID))
    expectBoth(docs)

    act(() => switchWorkspaceView(ALL_WORKSPACE_VIEW_ID))
    act(() => result.current.editor.patchActivityFilters({ hideArchivedWorkspaces: false }))
    expectBoth(api, docs, cli, archived)
  })

  it('leaves out the parent the sidebar adds only to nest a matching child', () => {
    const parent = makeWorktree('parent', 'Parent', { tags: [], instanceId: 'parent-instance' })
    const child = makeWorktree('child', 'Child', {
      tags: ['Backend'],
      instanceId: 'child-instance'
    })
    const lineage: WorktreeLineage = {
      worktreeId: child.id,
      worktreeInstanceId: 'child-instance',
      parentWorktreeId: parent.id,
      parentWorktreeInstanceId: 'parent-instance',
      origin: 'manual',
      capture: { source: 'manual-action', confidence: 'explicit' },
      createdAt: 0
    }
    seed([parent, child])
    useAppStore.setState({ worktreeLineageById: { [child.id]: lineage } })
    act(() => switchWorkspaceView(backendView.id))
    const { result } = renderBoardAndSidebar()

    expect(result.current.sidebar).toEqual(identities(parent, child))
    expect(result.current.board).toEqual(identities(child))
  })

  it('keeps a single-host filter host-qualified when workspace ids collide', () => {
    const local = makeWorktree('shared', 'Local workspace', { hostId: 'local' })
    const ssh = makeWorktree('shared', 'SSH workspace', { hostId: 'ssh:box' })
    seed([local, ssh])
    useAppStore.setState({ visibleWorkspaceHostIds: ['local'] })
    const { result } = renderBoardAndSidebar()

    expect(result.current.board).toEqual(identities(local))
  })

  it('keeps a structured-chat workspace visible when sleeping workspaces are hidden', () => {
    const worktree = makeWorktree('chat', 'Chat workspace')
    const structuredTab: Tab = {
      id: 'chat-tab',
      entityId: 'chat-session',
      groupId: 'chat-group',
      worktreeId: worktree.id,
      contentType: 'agent-session',
      agentSessionAgent: 'codex',
      label: 'Chat',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    }
    seed([worktree])
    useAppStore.setState({
      unifiedTabsByWorktree: { [worktree.id]: [structuredTab] },
      structuredChatSleptAtByPaneKey: {
        [structuredAgentSessionPaneKey(structuredTab.id, structuredTab.entityId)]: null
      },
      showSleepingWorkspaces: false
    })
    const { result } = renderBoardAndSidebar()

    expect(result.current.board).toEqual(identities(worktree))
  })
})
