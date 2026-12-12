// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResourceManagerWorktreeTarget } from './resource-manager-worktree-target'
import { ResourceSessionInventoryCache } from './resource-session-inventory-cache'
import type { DaemonSession, UnifiedSessionRow } from './resource-usage-merge-types'

const mocks = vi.hoisted(() => ({
  activateAndRevealWorkspace: vi.fn(),
  activateAndRevealWorktree: vi.fn(),
  worktrees: [] as ResourceManagerWorktreeTarget[]
}))

vi.mock('@/lib/worktree-activation', () => ({
  activateAndRevealWorkspace: mocks.activateAndRevealWorkspace,
  activateAndRevealWorktree: mocks.activateAndRevealWorktree
}))
vi.mock('@/lib/activate-tab-and-focus-pane', () => ({ activateTabAndFocusPane: vi.fn() }))
vi.mock('../../store', () => ({ useAppStore: { getState: () => ({}) } }))
vi.mock('../../store/selectors', () => ({ getAllWorktreesFromState: () => mocks.worktrees }))
vi.mock('../sidebar/delete-worktree-flow', () => ({ runWorktreeDelete: vi.fn() }))

import { useResourceUsageActions } from './use-resource-usage-actions'
import { ptyTerminationReason } from './use-resource-pty-actions'

function renderActions(overrides: Partial<Parameters<typeof useResourceUsageActions>[0]> = {}) {
  return renderLiveActions(overrides).result.current
}

function renderLiveActions(overrides: Partial<Parameters<typeof useResourceUsageActions>[0]> = {}) {
  return renderHook(() =>
    useResourceUsageActions({
      setCollapsedRepos: vi.fn(),
      setCollapsedWorktrees: vi.fn(),
      tabsByWorktree: {},
      setOpen: vi.fn(),
      setActiveView: vi.fn(),
      openModal: vi.fn(),
      openSpacePage: vi.fn(),
      refreshSessions: vi.fn(async () => {}),
      removeSession: vi.fn(),
      removeSessions: vi.fn(),
      sessions: [],
      resourceSessionBindings: {
        tabsByWorktree: {},
        ptyIdsByTabId: {},
        workspaceSessionReady: true
      },
      workspaceSessionReady: true,
      killConfirm: null,
      setKillConfirm: vi.fn(),
      setKilling: vi.fn(),
      mountedRef: { current: true },
      cancelPopoverBodyFocusFrame: vi.fn(),
      popoverBodyRef: { current: null },
      popoverBodyFocusFrameRef: { current: null },
      ...overrides
    })
  )
}

beforeEach(() => {
  mocks.activateAndRevealWorkspace.mockReset()
  mocks.activateAndRevealWorktree.mockReset()
  mocks.worktrees = [{ id: 'repo::/notes', hostId: 'ssh:box' }]
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Resource Manager row navigation', () => {
  it('activates a folder workspace row through the workspace dispatcher', () => {
    renderActions().navigateToWorktree('folder:notes')

    expect(mocks.activateAndRevealWorkspace).toHaveBeenCalledWith('folder:notes')
    expect(mocks.activateAndRevealWorktree).not.toHaveBeenCalled()
  })

  it('still routes worktree rows through the host-resolved activator', () => {
    renderActions().navigateToWorktree('repo::/notes')

    expect(mocks.activateAndRevealWorktree).toHaveBeenCalledWith('repo::/notes', {
      executionHostId: 'ssh:box'
    })
    expect(mocks.activateAndRevealWorkspace).not.toHaveBeenCalled()
  })
})

describe('Resource Manager completion identity', () => {
  const session = (id: string, incarnationId?: string): DaemonSession => ({
    id,
    incarnationId,
    cwd: '/workspace',
    title: id,
    fencedTermination: incarnationId !== undefined,
    agentOwnership: 'absent'
  })

  it('removes only captured bulk targets after a replacement is published', async () => {
    vi.useFakeTimers()
    const original = [session('one', 'A'), session('two', 'C')]
    const replacement = session('one', 'B')
    const list = vi.fn().mockResolvedValue(original)
    const cache = new ResourceSessionInventoryCache(list, false)
    cache.setActive(true)
    await cache.refresh()
    const { promise: pending, resolve: finish } = Promise.withResolvers<{ outcome: 'ended' }>()
    const killFenced = vi.fn(() => pending)
    vi.stubGlobal('api', { pty: { killFenced } })
    const actions = renderActions({
      sessions: original,
      removeSession: (id, incarnationId) => cache.remove(id, incarnationId),
      removeSessions: (targets) => cache.removeMany(targets),
      refreshSessions: cache.refresh
    })
    let completion!: Promise<void>
    act(() => {
      completion = actions.handleKillOrphans()
    })
    list.mockResolvedValue([replacement, original[1]])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(cache.getSnapshot().sessionInventory.sessions).toEqual([replacement, original[1]])
    await act(async () => {
      finish({ outcome: 'ended' })
      await completion
    })
    expect(cache.getSnapshot().sessionInventory.sessions).toEqual([replacement])
    list.mockResolvedValue([replacement])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(cache.getSnapshot().sessionInventory.sessions).toEqual([replacement])
    cache.setActive(false)
  })

  it.each([false, true])(
    'retains a replacement after individual completion: %j',
    async (confirmed) => {
      vi.useFakeTimers()
      const incarnationId = 'A'
      const original = session('one', incarnationId)
      const replacement = session('one', 'B')
      const list = vi.fn().mockResolvedValue([original])
      const cache = new ResourceSessionInventoryCache(list, false)
      cache.setActive(true)
      await cache.refresh()
      const { promise: pending, resolve: finish } = Promise.withResolvers<{ outcome: 'ended' }>()
      const killFenced = vi.fn(() => pending)
      vi.stubGlobal('api', { pty: { killFenced } })
      const row: UnifiedSessionRow = {
        sessionId: original.id,
        incarnationId,
        paneKey: null,
        pid: 1,
        label: 'one',
        bound: confirmed,
        agentOwnership: 'absent',
        tabId: null,
        cpu: null,
        memory: null,
        hasLocalSamples: false
      }
      const actions = renderActions({
        sessions: [original],
        killConfirm: confirmed ? row : null,
        removeSession: (id, identity) => cache.remove(id, identity),
        removeSessions: (targets) => cache.removeMany(targets),
        refreshSessions: cache.refresh
      })
      let completion: Promise<void> | undefined
      act(() => {
        if (confirmed) {
          completion = actions.runKillConfirmed()
        } else {
          actions.handleKillSession(row)
        }
      })
      expect(killFenced).toHaveBeenCalledExactlyOnceWith({
        id: 'one',
        expectedIncarnationId: 'A',
        requireNoAgentOwner: true,
        requireUnattached: !confirmed
      })
      list.mockResolvedValue([replacement])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(cache.getSnapshot().sessionInventory.sessions).toEqual([replacement])
      await act(async () => {
        finish({ outcome: 'ended' })
        await pending
        await completion
        await vi.advanceTimersByTimeAsync(100)
      })
      expect(cache.getSnapshot().sessionInventory.sessions).toEqual([replacement])
      cache.setActive(false)
    }
  )

  it('does not end an orphan on a host that cannot fence the PTY incarnation', async () => {
    const kill = vi.fn()
    const killFenced = vi.fn()
    vi.stubGlobal('api', { pty: { kill, killFenced } })
    const removeSessions = vi.fn()
    const actions = renderActions({ sessions: [session('legacy')], removeSessions })
    await act(() => actions.handleKillOrphans())
    expect(kill).not.toHaveBeenCalled()
    expect(killFenced).not.toHaveBeenCalled()
    expect(removeSessions).toHaveBeenCalledWith([])
  })

  describe('exact-owner confirmation', () => {
    const reviewedRow = (incarnationId?: string): UnifiedSessionRow => ({
      sessionId: 'one',
      incarnationId,
      paneKey: null,
      pid: 1,
      label: 'one',
      bound: true,
      agentOwnership: 'absent',
      tabId: null,
      cpu: null,
      memory: null,
      hasLocalSamples: false
    })
    const idOnlyAmbiguous: DaemonSession = {
      id: 'one',
      cwd: '',
      title: '',
      ownerAmbiguous: true,
      fencedTermination: false,
      agentOwnership: 'unknown'
    }

    it('asks first and sends nothing until the reviewed current session is confirmed', async () => {
      const kill = vi.fn()
      const killFenced = vi.fn(async () => ({ outcome: 'ended' as const }))
      vi.stubGlobal('api', { pty: { kill, killFenced } })
      const setKillConfirm = vi.fn()
      const row = reviewedRow('A')
      const { result } = renderLiveActions({ sessions: [session('one', 'A')], setKillConfirm })

      act(() => result.current.handleKillSession(row))

      expect(setKillConfirm).toHaveBeenCalledExactlyOnceWith(row)
      expect(killFenced).not.toHaveBeenCalled()
      expect(kill).not.toHaveBeenCalled()
    })

    it.each([
      ['a replacement now owns the id', [session('one', 'B')], 'A', 'stale'],
      ['the session is gone', [], 'A', 'stale'],
      ['two daemons report the id', [session('one', 'A'), session('one', 'A')], 'A', 'ambiguous'],
      ['the id-only ambiguous row', [idOnlyAmbiguous], undefined, 'ambiguous'],
      ['an old host cannot fence it', [session('one')], undefined, 'unsupported']
    ] as const)(
      'refuses with its own reason before confirming when %s',
      (_case, sessions, incarnationId, reason) => {
        const kill = vi.fn()
        const killFenced = vi.fn()
        vi.stubGlobal('api', { pty: { kill, killFenced } })
        const setKillConfirm = vi.fn()
        const { result } = renderLiveActions({ sessions: [...sessions], setKillConfirm })

        act(() => result.current.handleKillSession(reviewedRow(incarnationId)))

        expect(result.current.actionError).toBe(ptyTerminationReason(reason))
        expect(setKillConfirm).not.toHaveBeenCalled()
        expect(killFenced).not.toHaveBeenCalled()
        expect(kill).not.toHaveBeenCalled()
      }
    )

    it('refuses at confirmation when the session was replaced after review', async () => {
      const kill = vi.fn()
      const killFenced = vi.fn()
      vi.stubGlobal('api', { pty: { kill, killFenced } })
      const { result } = renderLiveActions({
        sessions: [session('one', 'B')],
        killConfirm: reviewedRow('A')
      })

      await act(() => result.current.runKillConfirmed())

      expect(result.current.actionError).toBe(ptyTerminationReason('stale'))
      expect(killFenced).not.toHaveBeenCalled()
      expect(kill).not.toHaveBeenCalled()
    })

    it('never falls back to an unchecked kill when the host exposes no fenced stop', async () => {
      const kill = vi.fn()
      vi.stubGlobal('api', { pty: { kill } })
      const { result } = renderLiveActions({
        sessions: [session('one', 'A')],
        killConfirm: reviewedRow('A')
      })

      await act(() => result.current.runKillConfirmed())

      expect(result.current.actionError).toBe(ptyTerminationReason('unsupported'))
      expect(kill).not.toHaveBeenCalled()
    })
  })
})
