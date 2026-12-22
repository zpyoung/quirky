import { describe, it, expect, vi, beforeEach } from 'vitest'
import './store-toast-and-agent-title-mocks-fixture'
import type { AppState } from '../types'
import { createTestStore, makeTab } from './store-test-helpers'
import { createStoreSessionMockApi } from './store-session-test-harness'
import { SESSION_REPO, sessionWorktree } from './store-session-hydration-fixture'
import { WT1, WT2, singleGroup, splitLayout, viewOf } from './store-workspace-scenario-fixture'

const mockApi = createStoreSessionMockApi()

const REMOTE_PTY = 'remote:web-env@@terminal-1'
const LAST_ACTIVITY = 1000

type TabSeed = Partial<ReturnType<typeof makeTab>>
type PtyCase = [
  title: string,
  action: 'updateTabPtyId' | 'clearTabPtyId',
  seed: { ptyIds?: string[]; tab?: TabSeed }
]

/** `WT1` holding terminal `tab-1` bound to `ptyIds`. */
function seedTerminal({
  ptyIds,
  tab,
  hostId,
  state
}: { ptyIds?: string[]; tab?: TabSeed; hostId?: 'local'; state?: Partial<AppState> } = {}) {
  const store = createTestStore()
  store.setState({
    repos: [SESSION_REPO],
    worktreesByRepo: {
      repo1: [
        sessionWorktree(WT1, { lastActivityAt: LAST_ACTIVITY, ...(hostId ? { hostId } : {}) })
      ]
    },
    tabsByWorktree: { [WT1]: [makeTab({ id: 'tab-1', worktreeId: WT1, ...tab })] },
    ...(ptyIds ? { ptyIdsByTabId: { 'tab-1': ptyIds } } : {}),
    ...state
  })
  return store
}

/** `seedTerminal` with the terminal also shown in the workspace's only tab group. */
const seedShownTerminal = (seed: Parameters<typeof seedTerminal>[0]) =>
  seedTerminal({
    ...seed,
    state: {
      ...singleGroup(WT1, [viewOf(WT1, 'group-1', 'tab-1')]),
      // activation has to cope with a workspace that has no saved layout yet
      layoutByWorktree: {},
      ...seed?.state
    }
  })

type Store = ReturnType<typeof createTestStore>

const tabOf = (store: Store) => store.getState().tabsByWorktree[WT1][0]
const worktreeOf = (store: Store) => store.getState().worktreesByRepo.repo1[0]

function expectNoActivityPersisted(): void {
  expect(mockApi.worktrees.updateMeta).not.toHaveBeenCalledWith(
    expect.objectContaining({
      updates: expect.objectContaining({ lastActivityAt: expect.any(Number) })
    })
  )
}

describe('terminal slice behaviors', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('preserves tabs omitted from a reorder request instead of dropping them', () => {
    const store = createTestStore()
    store.setState({
      tabsByWorktree: {
        [WT1]: ['tab-a', 'tab-b', 'tab-c'].map((id, index) =>
          makeTab({ id, worktreeId: WT1, sortOrder: index, createdAt: index + 1 })
        )
      }
    })

    store.getState().reorderTabs(WT1, ['tab-c', 'tab-a'])

    expect(store.getState().tabsByWorktree[WT1]).toEqual([
      expect.objectContaining({ id: 'tab-c', sortOrder: 0 }),
      expect.objectContaining({ id: 'tab-a', sortOrder: 1 }),
      expect.objectContaining({ id: 'tab-b', sortOrder: 2 })
    ])
  })

  it('falls back to the previous PTY id when clearing the active pane PTY', () => {
    const store = seedTerminal({
      hostId: 'local',
      ptyIds: ['pty-1', 'pty-2'],
      tab: { ptyId: 'pty-2' }
    })

    store.getState().clearTabPtyId('tab-1', 'pty-2')

    expect(tabOf(store).ptyId).toBe('pty-1')
    expect(store.getState().ptyIdsByTabId['tab-1']).toEqual(['pty-1'])
  })

  it('keeps the original tab-level PTY when a split pane adds another PTY', () => {
    const store = seedTerminal({ hostId: 'local', ptyIds: ['pty-1'], tab: { ptyId: 'pty-1' } })

    store.getState().updateTabPtyId('tab-1', 'pty-2')

    expect(tabOf(store).ptyId).toBe('pty-1')
    expect(store.getState().ptyIdsByTabId['tab-1']).toEqual(['pty-1', 'pty-2'])
  })

  it.each<PtyCase>([
    ['recording a spawned PTY', 'updateTabPtyId', {}],
    ['clearing a PTY', 'clearTabPtyId', { ptyIds: ['pty-fresh'], tab: { ptyId: 'pty-fresh' } }]
  ])('preserves unrelated worktree tab arrays when %s', (_title, action, seed) => {
    const store = seedTerminal(seed)
    store.setState({
      worktreesByRepo: { repo1: [WT1, WT2].map((id) => sessionWorktree(id, { hostId: 'local' })) },
      tabsByWorktree: {
        ...store.getState().tabsByWorktree,
        [WT2]: [makeTab({ id: 'tab-2', worktreeId: WT2 })]
      }
    })
    const before = store.getState().tabsByWorktree

    store.getState()[action]('tab-1', 'pty-fresh')

    const after = store.getState().tabsByWorktree
    expect(after[WT1]).not.toBe(before[WT1])
    expect(after[WT2]).toBe(before[WT2])
  })

  it('changes only the owning worktree tab array when recording a PTY in a large session', () => {
    const store = createTestStore()
    const worktrees = Array.from({ length: 125 }, (_, index) =>
      sessionWorktree(`repo1::/path/wt-${index}`, { hostId: 'local' })
    )
    store.setState({
      repos: [SESSION_REPO],
      worktreesByRepo: { repo1: worktrees },
      tabsByWorktree: Object.fromEntries(
        worktrees.map((worktree, index) => [
          worktree.id,
          [makeTab({ id: `tab-${index}`, worktreeId: worktree.id })]
        ])
      )
    })
    const before = store.getState().tabsByWorktree

    store.getState().updateTabPtyId('tab-73', 'pty-fresh')

    const after = store.getState().tabsByWorktree
    const changed = Object.keys(after).filter((id) => after[id] !== before[id])
    expect(changed).toEqual(['repo1::/path/wt-73'])
  })

  it.each<PtyCase>([
    ['attaching', 'updateTabPtyId', {}],
    ['clearing', 'clearTabPtyId', { ptyIds: [REMOTE_PTY], tab: { ptyId: REMOTE_PTY } }]
  ])(
    'does not persist worktree activity when %s a mirrored remote runtime PTY',
    (_title, action, seed) => {
      const store = seedTerminal(seed)

      store.getState()[action]('tab-1', REMOTE_PTY)

      expect(worktreeOf(store).lastActivityAt).toBe(LAST_ACTIVITY)
      expect(mockApi.worktrees.updateMeta).not.toHaveBeenCalled()
    }
  )

  // Why: a click's fresh spawn on dead-PTY tabs would bump activity and float the worktree up Recent; pendingActivationSpawn prevents it (PR 310e9daf).
  it('does not bump lastActivityAt when a click-driven fresh spawn follows setActiveWorktree', () => {
    // A null-ptyId tab hits setActiveWorktree's allDead branch, which tags pendingActivationSpawn.
    const store = seedShownTerminal({ ptyIds: [], tab: { ptyId: null } })

    store.getState().setActiveWorktree(WT1)
    expect(tabOf(store).pendingActivationSpawn).toBe(true)

    // The fresh spawn coming back from TerminalPane's remount.
    store.getState().updateTabPtyId('tab-1', 'pty-fresh')

    expect(worktreeOf(store).lastActivityAt).toBe(LAST_ACTIVITY)
    expectNoActivityPersisted()
    // The flag is consumed so a later legit respawn (codex restart etc.) isn't silently suppressed too.
    expect(tabOf(store).pendingActivationSpawn).toBeUndefined()
  })

  it('bumps activation generation for slept wake-hint tabs with no live PTY', () => {
    const store = seedShownTerminal({
      ptyIds: [],
      tab: { ptyId: 'wake-hint-session', generation: 2 }
    })

    store.getState().setActiveWorktree(WT1)

    expect(tabOf(store).generation).toBe(3)
    expect(tabOf(store).pendingActivationSpawn).toBe(true)
  })

  // Why: first activation tags every tab (even live-looking ptyIds, since reconnect may repopulate before mount); re-activation must not re-tag or it drops later spawns.
  it('tags on first activation but not on re-activation', () => {
    const store = seedShownTerminal({ ptyIds: ['pty-restored'], tab: { ptyId: 'pty-restored' } })

    store.getState().setActiveWorktree(WT1)
    expect(tabOf(store).pendingActivationSpawn).toBe(true)

    // updateTabPtyId from the pane mount consumes the tag.
    store.getState().updateTabPtyId('tab-1', 'pty-live')
    expect(tabOf(store).pendingActivationSpawn).toBeUndefined()

    // Re-activation must NOT tag again, or a later legit spawn (codex restart, new pane) is dropped.
    store.getState().setActiveWorktree(null)
    store.getState().setActiveWorktree(WT1)
    expect(tabOf(store).pendingActivationSpawn).toBeUndefined()
  })

  // Why: re-activating dead-PTY worktrees triggers the allDead respawn (a click side-effect, not activity) that first-activation tagging misses, so tag it too.
  it('does not bump lastActivityAt when a re-activation respawns dead PTYs', () => {
    // Wake-hint ptyId but no live PTY, on a workspace already activated this session.
    const store = seedShownTerminal({
      ptyIds: [],
      tab: { ptyId: 'wake-hint-session' },
      state: { everActivatedWorktreeIds: new Set([WT1]) }
    })

    store.getState().setActiveWorktree(WT1)
    expect(tabOf(store).pendingActivationSpawn).toBe(true)
    const sortEpochBeforeSpawn = store.getState().sortEpoch

    // Stale wake-hint reattach fails before a fresh spawn; the clear suppresses its own bump without consuming the spawn suppression.
    store.getState().clearTabPtyId('tab-1', 'wake-hint-session')
    expect(tabOf(store).pendingActivationSpawn).toBe(true)

    store.getState().updateTabPtyId('tab-1', 'pty-fresh')

    expect(worktreeOf(store).lastActivityAt).toBe(LAST_ACTIVITY)
    expect(store.getState().sortEpoch).toBe(sortEpochBeforeSpawn)
    expectNoActivityPersisted()
    // The flag is consumed so a later legitimate respawn still bumps.
    expect(tabOf(store).pendingActivationSpawn).toBeUndefined()
  })

  it('suppresses every pane spawn from a click-driven split-layout remount', () => {
    const store = seedShownTerminal({
      ptyIds: [],
      tab: { ptyId: null },
      state: {
        everActivatedWorktreeIds: new Set([WT1]),
        terminalLayoutsByTabId: {
          'tab-1': { ...splitLayout('leaf-1', 'leaf-2'), activeLeafId: 'leaf-1' }
        }
      }
    })

    store.getState().setActiveWorktree(WT1)
    expect(tabOf(store).pendingActivationSpawn).toBe(2)

    store.getState().updateTabPtyId('tab-1', 'pty-pane-1')
    expect(tabOf(store).pendingActivationSpawn).toBe(true)

    store.getState().updateTabPtyId('tab-1', 'pty-pane-2')

    expect(worktreeOf(store).lastActivityAt).toBe(LAST_ACTIVITY)
    expectNoActivityPersisted()
    expect(tabOf(store).pendingActivationSpawn).toBeUndefined()
  })

  // Why: first-visit worktrees auto-create a pendingActivationSpawn tab so the spawn doesn't stamp lastActivityAt and bounce Recent.
  it('does not bump lastActivityAt when createTab auto-creates for a first-visit worktree', () => {
    const store = seedTerminal({
      state: { tabsByWorktree: {}, ptyIdsByTabId: {}, activeWorktreeId: WT1 }
    })

    // Terminal.tsx's auto-create effect tags the tab as activation-driven.
    const newTab = store
      .getState()
      .createTab(WT1, undefined, undefined, { pendingActivationSpawn: true })
    expect(tabOf(store).pendingActivationSpawn).toBe(true)

    store.getState().updateTabPtyId(newTab.id, 'pty-fresh')

    expect(worktreeOf(store).lastActivityAt).toBe(LAST_ACTIVITY)
    expectNoActivityPersisted()
    expect(tabOf(store).pendingActivationSpawn).toBeUndefined()
  })

  // Why: real background events (agent output, OSC titles) must still bump activity; only activation-driven spawns are suppressed.
  it('bumps lastActivityAt for a fresh spawn with no activation tag', () => {
    const store = seedTerminal({ hostId: 'local', tab: { ptyId: null } })

    store.getState().updateTabPtyId('tab-1', 'pty-fresh')

    expect(worktreeOf(store).lastActivityAt).toBeGreaterThan(LAST_ACTIVITY)
    expect(mockApi.worktrees.updateMeta).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreeId: WT1,
        updates: expect.objectContaining({ lastActivityAt: expect.any(Number) })
      })
    )
  })
})
