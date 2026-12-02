import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WorktreeMetaPersistModule from '../worktrees/metadata/worktree-meta-persist'
import { persistWorktreeMeta } from '../worktrees/metadata/worktree-meta-persist'
import { makeWorktree } from '../worktrees-slice-test-fixtures'
import {
  addLiveTerminalTab,
  createAttentionStore,
  installAttentionMockApi,
  WS_A,
  type AttentionStore
} from './workspace-unread-characterization-fixture'
import {
  completeAgentTurn,
  ringBell,
  toggleUnreadByUser
} from './workspace-unread-characterization-driver'

vi.mock('sonner', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() }
}))

vi.mock('../worktrees/metadata/worktree-meta-persist', async (importOriginal) => {
  const actual = await importOriginal<typeof WorktreeMetaPersistModule>()
  return { ...actual, persistWorktreeMeta: vi.fn(async () => undefined) }
})

beforeEach(() => {
  vi.clearAllMocks()
  installAttentionMockApi()
})

function sourceOf(store: AttentionStore, id: string) {
  return store.getState().worktreesByRepo.repo1.find((worktree) => worktree.id === id)?.unreadSource
}

function persistedSources() {
  return vi.mocked(persistWorktreeMeta).mock.calls.map(([, , updates]) => updates.unreadSource)
}

describe('unread source on the renderer raise paths', () => {
  it('records a bell as the source', () => {
    const { store } = createAttentionStore()
    ringBell(store, addLiveTerminalTab(store, WS_A, 'tab-a1'))

    expect(sourceOf(store, WS_A)).toBe('bell')
    expect(persistedSources()).toEqual(['bell'])
  })

  it('upgrades a bell to agent news and never downgrades it back', () => {
    const { store } = createAttentionStore({ experimental: true })
    const pane = addLiveTerminalTab(store, WS_A, 'tab-a1')
    ringBell(store, pane)
    completeAgentTurn(store, { worktreeId: WS_A, paneKey: null })
    expect(sourceOf(store, WS_A)).toBe('agent')

    ringBell(store, pane)
    expect(sourceOf(store, WS_A)).toBe('agent')
    expect(persistedSources()).toEqual(['bell', 'agent'])
  })

  it('leaves an unknown source alone, so a bell cannot reclassify an older client’s flag', () => {
    const { store } = createAttentionStore()
    store.setState({
      worktreesByRepo: {
        repo1: [makeWorktree({ id: WS_A, repoId: 'repo1', path: '/path/a', isUnread: true })]
      }
    })
    ringBell(store, addLiveTerminalTab(store, WS_A, 'tab-a1'))

    expect(sourceOf(store, WS_A)).toBeUndefined()
    expect(persistedSources()).toEqual([])
  })

  it('records Mark as unread as the user’s, and clears the source when it lowers', async () => {
    const { store } = createAttentionStore()
    toggleUnreadByUser(store, store.getState().worktreesByRepo.repo1[0]!)
    await Promise.resolve()
    expect(sourceOf(store, WS_A)).toBe('user')

    toggleUnreadByUser(store, store.getState().worktreesByRepo.repo1[0]!)
    await Promise.resolve()
    expect(sourceOf(store, WS_A)).toBeNull()
  })
})
