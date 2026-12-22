import type { StoreApi } from 'zustand/vanilla'
import { describe, expect, it, vi } from 'vitest'
import { createEditorTabsStore } from './editor-slice-test-harness'
import type { AppState } from '../types'
import { repoFile } from './editor-tab-fixture'
import { captureEditorOpenLinkIntent } from './editor/tabs/editor-open-target-group'
import { removeGroupLayoutLeaf } from '../../../../shared/workspace-layout/tab-group-layout-tree'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const fileInput = (filePath: string, worktreeId = 'wt-1') =>
  repoFile(filePath.replace('/repo/', ''), { filePath, worktreeId })

const openForLink = (
  store: StoreApi<AppState>,
  intent: ReturnType<typeof captureEditorOpenLinkIntent>,
  input = fileInput('/repo/link.ts')
) => store.getState().openFileForLink(input, {}, intent)

function splitRight(store: StoreApi<AppState>, groupId: string): string {
  const created = store.getState().createEmptySplitGroup('wt-1', groupId, 'right')
  if (!created) {
    throw new Error('Expected split group')
  }
  return created
}

function addTab(
  store: StoreApi<AppState>,
  contentType: 'terminal' | 'agent-session',
  id: string,
  groupId?: string
): void {
  store.getState().createUnifiedTab('wt-1', contentType, {
    id,
    entityId: `${id}-entity`,
    label: id,
    ...(groupId ? { targetGroupId: groupId } : {})
  })
}

const groups = (store: StoreApi<AppState>) => store.getState().groupsByWorktree['wt-1']!
const tabForFile = (store: StoreApi<AppState>, filePath: string) =>
  store.getState().unifiedTabsByWorktree['wt-1']!.find((tab) => tab.entityId === filePath)

function addEditor(store: StoreApi<AppState>, filePath: string, groupId: string): void {
  store.getState().openFile(fileInput(filePath), { targetGroupId: groupId })
}

/** Drops a tab the way a close would, without the terminal slice the harness lacks. */
function removeTab(store: StoreApi<AppState>, tabId: string): void {
  const state = store.getState()
  store.setState({
    unifiedTabsByWorktree: {
      'wt-1': state.unifiedTabsByWorktree['wt-1']!.filter((tab) => tab.id !== tabId)
    },
    groupsByWorktree: {
      'wt-1': state.groupsByWorktree['wt-1']!.map((group) => {
        const tabOrder = group.tabOrder.filter((id) => id !== tabId)
        return { ...group, tabOrder, activeTabId: tabOrder.at(-1) ?? null }
      })
    }
  })
}

function removeGroup(store: StoreApi<AppState>, groupId: string): void {
  const state = store.getState()
  store.setState({
    groupsByWorktree: {
      'wt-1': state.groupsByWorktree['wt-1']!.filter((group) => group.id !== groupId)
    },
    layoutByWorktree: {
      'wt-1': removeGroupLayoutLeaf(state.layoutByWorktree['wt-1']!, groupId)!
    }
  })
}

function focus(store: StoreApi<AppState>, groupId: string): void {
  store.setState({ activeGroupIdByWorktree: { 'wt-1': groupId } })
}

function groupOfFile(store: StoreApi<AppState>, filePath: string): string[] {
  return (store.getState().unifiedTabsByWorktree['wt-1'] ?? [])
    .filter((tab) => tab.entityId === filePath)
    .map((tab) => tab.groupId)
}

/** A store whose only tab is the source, and that tab's group. */
function sourceStore(source: 'terminal' | 'agent-session' = 'terminal') {
  const store = createEditorTabsStore()
  addTab(store, source, 'source')
  return { store, a: store.getState().groupsByWorktree['wt-1']![0]!.id }
}

/** Three columns A–B–C with a terminal source tab in A. */
function columnsStore(
  middle: 'terminal' | 'editor' = 'terminal',
  right: 'terminal' | 'editor' = 'terminal'
) {
  const { store, a } = sourceStore()
  const b = splitRight(store, a)
  const c = splitRight(store, b)
  for (const [groupId, kind] of [
    [b, middle],
    [c, right]
  ] as const) {
    if (kind === 'editor') {
      addEditor(store, `/repo/${groupId}-seed.ts`, groupId)
    } else {
      addTab(store, 'terminal', `${groupId}-terminal`, groupId)
    }
  }
  focus(store, a)
  return { store, a, b, c }
}

function linkIntent(store: StoreApi<AppState>, explicit = false) {
  return captureEditorOpenLinkIntent(store.getState(), 'wt-1', 'source', {
    explicitSourceGroup: explicit
  })
}

describe('file links open beside their source', () => {
  it('captures the source only within the workspace that owns the link', () => {
    const store = createEditorTabsStore()
    store.getState().createUnifiedTab('wt-2', 'terminal', { id: 'source' })
    addTab(store, 'terminal', 'source')

    expect(linkIntent(store)?.workspaceId).toBe('wt-1')
    expect(captureEditorOpenLinkIntent(store.getState(), 'missing', 'source')).toBeNull()
  })

  it('moves a native-chat link from the chat group to the neighboring editor', () => {
    const { store, a } = sourceStore('agent-session')
    const b = splitRight(store, a)
    addEditor(store, '/repo/seed.ts', b)
    focus(store, a)

    store.getState().openFile(fileInput('/repo/plain.ts'))
    const opened = openForLink(store, linkIntent(store))

    // Why: the plain open documents the unchanged baseline for callers without link intent.
    expect(groupOfFile(store, '/repo/plain.ts')).toEqual([a])
    expect(groupOfFile(store, '/repo/link.ts')).toEqual([b])
    expect(opened).toMatchObject({ fileId: '/repo/link.ts', groupId: b })
  })

  it('covers the adjacent terminal instead of jumping to a nonadjacent editor', () => {
    const { store, a, b, c } = columnsStore('terminal', 'editor')

    store.getState().openFile(fileInput('/repo/plain.ts'))
    focus(store, a)
    openForLink(store, linkIntent(store))

    expect(groupOfFile(store, '/repo/plain.ts')).toEqual([c])
    expect(groupOfFile(store, '/repo/link.ts')).toEqual([b])
  })

  it('selects an existing unselected view of the file over a nearby editor', () => {
    const { store, a, b, c } = columnsStore('editor', 'terminal')
    addEditor(store, '/repo/link.ts', c)
    store.getState().activateTab(`${c}-terminal`)
    focus(store, a)
    const existing = tabForFile(store, '/repo/link.ts')!

    const opened = openForLink(store, linkIntent(store))

    expect(groupOfFile(store, '/repo/link.ts')).toEqual([c])
    expect(opened).toEqual({ fileId: '/repo/link.ts', viewStateId: existing.id, groupId: c })
    expect(groups(store).find((g) => g.id === c)?.activeTabId).toBe(existing.id)
    expect(b).not.toBe(c)
  })

  it('reuses the source view when only the source group holds the file', () => {
    const { store, a } = columnsStore()
    addEditor(store, '/repo/link.ts', a)
    store.getState().activateTab('source')

    const opened = openForLink(store, linkIntent(store))

    expect(groupOfFile(store, '/repo/link.ts')).toEqual([a])
    expect(store.getState().openFiles.filter((f) => f.filePath === '/repo/link.ts')).toHaveLength(1)
    expect(opened?.groupId).toBe(a)
  })

  it('keeps placement on the captured source when focus moves during resolution', () => {
    const { store, b, c } = columnsStore()
    const intent = linkIntent(store)
    focus(store, c)

    openForLink(store, intent)

    expect(groupOfFile(store, '/repo/link.ts')).toEqual([b])
  })

  it('follows a source tab that moved to another group while its old group survives', () => {
    const { store, a, b, c } = columnsStore()
    addTab(store, 'terminal', 'keeps-a-alive', a)
    const intent = linkIntent(store)
    store.getState().moveUnifiedTabToGroup(intent!.sourceTabId, b)

    openForLink(store, intent)

    // From B the preferred neighbor is C; a stale source in A would choose B.
    expect(groupOfFile(store, '/repo/link.ts')).toEqual([c])
  })

  it('uses default placement once the source tab has closed', () => {
    const { store, a, c } = columnsStore('terminal', 'editor')
    addTab(store, 'terminal', 'keeps-a-alive', a)
    const intent = linkIntent(store)
    removeTab(store, intent!.sourceTabId)
    focus(store, a)

    openForLink(store, intent)

    // The focused terminal's existing preference sends the file to the visible editor.
    expect(groupOfFile(store, '/repo/link.ts')).toEqual([c])
  })

  it('uses destination defaults when resolution routes to another workspace', () => {
    const { store } = columnsStore()

    const opened = openForLink(store, linkIntent(store), fileInput('/other/link.ts', 'wt-2'))

    expect(opened?.groupId).toBe(store.getState().groupsByWorktree['wt-2']?.[0]?.id)
  })

  it('pins an explicit request to the captured group even when another group has the file', () => {
    const { store, a, c } = columnsStore()
    addEditor(store, '/repo/link.ts', c)
    store.getState().activateTab('source')

    const opened = openForLink(store, linkIntent(store, true))

    expect(opened?.groupId).toBe(a)
    expect(groupOfFile(store, '/repo/link.ts').sort()).toEqual([a, c].sort())
  })

  it('refuses an explicit request whose group closed, without touching editor state', () => {
    const { store, b } = columnsStore()
    store.getState().activateTab(`${b}-terminal`)
    const intent = captureEditorOpenLinkIntent(store.getState(), 'wt-1', `${b}-terminal`, {
      explicitSourceGroup: true
    })
    removeGroup(store, b)
    const before = store.getState().openFiles

    const opened = openForLink(store, intent)

    expect(opened).toBeNull()
    expect(store.getState().openFiles).toBe(before)
    expect(groups(store).some((g) => g.id === b)).toBe(false)
  })

  it('refuses when the chosen group disappears at the mutation seam', () => {
    const { store, b } = columnsStore()
    const intent = linkIntent(store)
    const unsubscribe = store.subscribe((state, previous) => {
      if (state.openFiles !== previous.openFiles) {
        unsubscribe()
        removeGroup(store, b)
      }
    })

    const opened = openForLink(store, intent)

    expect(opened).toBeNull()
    expect(groupOfFile(store, '/repo/link.ts')).toEqual([])
    expect(groups(store).some((g) => g.id === b)).toBe(false)
  })

  it('returns the created view and focuses it', () => {
    const { store, b } = columnsStore()

    const opened = openForLink(store, linkIntent(store))
    const view = tabForFile(store, '/repo/link.ts')

    expect(opened).toEqual({ fileId: '/repo/link.ts', viewStateId: view?.id, groupId: b })
    expect(store.getState().activeGroupIdByWorktree['wt-1']).toBe(b)
    expect(store.getState().pendingEditorFocusRequest).toMatchObject({
      fileId: '/repo/link.ts',
      viewStateId: view?.id
    })
  })

  it('keeps the source in place when it is the only group', () => {
    const { store, a } = sourceStore()

    const opened = openForLink(store, linkIntent(store))

    expect(opened?.groupId).toBe(a)
    expect(groups(store)).toHaveLength(1)
  })
})
