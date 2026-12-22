import { describe, it, expect, vi } from 'vitest'
import './store-toast-and-agent-title-mocks-fixture'
import './store-pty-dispatcher-mock-fixture'
import { replayTerminalLayout } from '@/components/terminal-pane/layout-serialization'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { buildWorkspaceSessionPayload } from '@/lib/workspace-session'
import { isTerminalLeafId } from '../../../../shared/stable-pane-id'
import { createStoreCascadesMockApi } from './store-cascades-test-harness'
import { createTestStore } from './store-test-helpers'
import { WT1, WT2, seedWorktrees, terminalRows } from './store-workspace-scenario-fixture'
import type { AppState } from '../types'

createStoreCascadesMockApi()

const TAKEN = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'

function emptyWorkspaces(worktreeIds = [WT1], state: Partial<AppState> = {}) {
  const store = createTestStore()
  seedWorktrees(store, worktreeIds, {
    groupsByWorktree: {},
    activeGroupIdByWorktree: {},
    unifiedTabsByWorktree: {},
    ...state
  })
  return store
}

const createWithId = (store: ReturnType<typeof createTestStore>, worktreeId: string, id: string) =>
  store.getState().createTab(worktreeId, undefined, undefined, { id })

describe('createTab first pane', () => {
  it('saves a plain new tab with its first pane already named, and mounts that pane', () => {
    const store = emptyWorkspaces()

    const tab = store.getState().createTab(WT1)
    const saved = buildWorkspaceSessionPayload(store.getState()).terminalLayoutsByTabId[tab.id]

    const leafId = saved?.activeLeafId
    expect(leafId && isTerminalLeafId(leafId)).toBe(true)
    expect(saved?.root).toEqual({ type: 'leaf', leafId })

    const createInitialPane = vi.fn((options: { leafId?: string }) => ({
      id: 1,
      leafId: options.leafId
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a single-leaf replay calls only createInitialPane.
    const manager = { createInitialPane } as unknown as PaneManager
    replayTerminalLayout(manager, saved, false)
    expect(createInitialPane).toHaveBeenCalledWith({ focus: false, leafId })
  })
})

// Why: CLI-spawned terminals stamp QUIRKY_PANE_KEY at spawn; renderer must adopt the tab under that id so hook events route correctly.
describe('createTab tabId hint', () => {
  it('uses the supplied id when no collision exists', () => {
    expect(createWithId(emptyWorkspaces(), WT1, TAKEN).id).toBe(TAKEN)
  })

  it('rejects a taken id instead of minting a fresh one', () => {
    const store = emptyWorkspaces([WT1], {
      tabsByWorktree: { [WT1]: terminalRows(WT1, TAKEN) }
    })
    const before = store.getState().tabsByWorktree

    expect(() => createWithId(store, WT1, TAKEN)).toThrow(`Terminal tab ${TAKEN} already exists`)
    expect(store.getState().tabsByWorktree).toBe(before)
  })

  it('treats tab ids as global and rejects hints that collide in another worktree', () => {
    const store = emptyWorkspaces([WT1, WT2], {
      tabsByWorktree: { [WT2]: terminalRows(WT2, TAKEN) }
    })

    expect(() => createWithId(store, WT1, TAKEN)).toThrow(`Terminal tab ${TAKEN} already exists`)
    expect(store.getState().tabsByWorktree[WT1]).toBeUndefined()
  })

  it.each([
    ['empty string hints instead of persisting an unusable tab id', ''],
    ['web mirror id hints instead of making them canonical host tab ids', 'web-terminal-host-tab-1']
  ])('ignores %s', (_title, hint) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const tab = createWithId(emptyWorkspaces(), WT1, hint)

      expect(tab.id).not.toBe(hint)
      expect(tab.id).not.toMatch(/^web-terminal-/)
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })
})
