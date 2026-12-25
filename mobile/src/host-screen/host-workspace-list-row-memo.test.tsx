import { createElement, Fragment, type ReactNode } from 'react'
import { act } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import type { Section, Worktree } from '../worktree/workspace-list-types'

const { rowRenders } = vi.hoisted(() => ({ rowRenders: vi.fn() }))

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    SectionList: ({
      sections,
      keyExtractor,
      renderItem
    }: {
      sections: Section[]
      keyExtractor: (item: Worktree) => string
      renderItem: (info: { item: Worktree }) => ReactNode
    }) =>
      sections.flatMap((section) =>
        section.data.map((item) =>
          createElement(Fragment, { key: keyExtractor(item) }, renderItem({ item }))
        )
      )
  })
)
vi.mock('../components/AgentSpinner', () => ({ AgentSpinner: () => null }))
vi.mock('../components/MobileRepoIcon', () => ({ MobileRepoIcon: () => null }))
vi.mock('../components/WorktreeAgentList', () => ({ WorktreeAgentList: () => null }))
// The row always renders the glyphs, so each call is one row render.
vi.mock('../components/WorktreeMetaGlyphs', () => ({
  prStateColor: () => '#000000',
  WorktreeMetaGlyphs: () => {
    rowRenders()
    return null
  }
}))
// Off this embedded path; mocked for their native imports.
vi.mock('../components/MobileSearchField', () => ({}))
vi.mock('../components/NewWorkspaceFab', () => ({ FAB_SIZE: 56 }))

import { buildSections } from '../worktree/workspace-list-sections'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../src/shared/workspace-view/workspace-row-filters'
import { HostWorkspaceList } from './host-workspace-list'
import { INITIAL_MOBILE_VIEW } from '../worktree/workspace-view-settings'

function worktree(id: string, overrides: Partial<Worktree> = {}): Worktree {
  return {
    worktreeId: `repo-1::${id}`,
    repoId: 'repo-1',
    repo: 'quirky',
    branch: `feature/${id}`,
    displayName: id,
    path: id,
    liveTerminalCount: 1,
    hasAttachedPty: true,
    unread: false,
    isPinned: false,
    linkedPR: null,
    status: 'active',
    ...overrides
  }
}

const noop = () => {}
const stable = { ref: { current: null }, repoById: new Map() }

function listProps(worktrees: Worktree[]) {
  // Each poll re-parses the payload, so rows are fresh objects even when nothing changed.
  const polled: Worktree[] = JSON.parse(JSON.stringify(worktrees))
  const sections = buildSections(polled, 'name', NO_WORKSPACE_ROW_FILTERS, '', 'none', new Set())
  const controller = {
    actions: { openWorktreeSession: noop, openNewWorktreeModal: noop },
    activeWorktreeScroll: { sectionListRef: stable.ref, onScrollToIndexFailed: noop },
    catalog: { refreshing: false, onRefresh: noop },
    client: null,
    tags: { colors: {}, failure: null },
    connState: 'connected',
    displayWorktrees: polled,
    embedded: true,
    hostCapabilities: [],
    insets: { bottom: 0 },
    isReadOnly: false,
    reconnectAttempts: 0,
    sectionsResult: { rawSections: sections, sections, repoById: stable.repoById },
    settings: {
      activeFilterCount: 0,
      toggleWorktreeLineage: noop,
      pendingViewChanges: { pending: [], stale: false }
    },
    state: {
      actionError: '',
      setActionTarget: noop,
      view: { ...INITIAL_MOBILE_VIEW, groupBy: 'none' },
      search: '',
      showSearch: false,
      worktreesLoaded: true
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list reads only the controller fields above on this connected, embedded, error-free path.
  return { controller } as unknown as Parameters<typeof HostWorkspaceList>[0]
}

/** Mounts the list on `rows`, then counts the row renders one more poll causes. */
function rowRendersOnPoll(rows: Worktree[], next: Worktree[]): number {
  const tree = mountTree(createElement(HostWorkspaceList, listProps(rows)))
  rowRenders.mockClear()
  act(() => tree.update(createElement(HostWorkspaceList, listProps(next))))
  return rowRenders.mock.calls.length
}

describe('host list rows across polls', () => {
  it('re-renders only the row whose worktree changed', () => {
    const rows = [worktree('a'), worktree('b'), worktree('c')]
    const changed = [rows[0]!, { ...rows[1]!, branch: 'feature/b-renamed' }, rows[2]!]

    expect(rowRendersOnPoll(rows, changed)).toBe(1)
  })

  it('re-renders only the workspace whose child roster changed', () => {
    const parent: NonNullable<Worktree['agents']>[number] = {
      paneKey: 'parent',
      parentPaneKey: null,
      state: 'working',
      agentType: 'codex',
      prompt: '',
      taskTitle: null,
      displayName: null,
      lastAssistantMessage: null,
      toolName: null,
      toolInput: null,
      interrupted: false,
      stateStartedAt: 1,
      updatedAt: 1,
      subagents: [{ id: 'child', state: 'working', startedAt: 1 }]
    }
    const row = worktree('a', { agents: [parent] })
    const changed = {
      ...row,
      agents: [{ ...parent, subagents: [{ id: 'child', state: 'waiting' as const, startedAt: 1 }] }]
    }

    expect(rowRendersOnPoll([row, worktree('b')], [changed, worktree('b')])).toBe(1)
  })
})
