import { describe, expect, it, vi } from 'vitest'
import { connectSuitePane, installPaneConnectionSuite } from './pty-connection-pane-suite-fixture'
// Must follow the suite fixture, which registers the dispatcher mock.
import { getEagerPtyBufferHandle } from './pty-dispatcher'
import { connectMockPanePty } from './pty-connection-test-connect-mock-pane'
import { createDeferred, flushAsyncTicks } from './pty-connection-test-async'
import { ptyConnectionTestMocks } from './pty-connection-mocks.spec'
import {
  createManager,
  createMockTransport,
  createPane,
  LEAF_1,
  LEAF_2,
  type ConnectCallbacks,
  type MockTransport
} from './pty-connection-test-pane-fixtures'
import type { StoreState } from './pty-connection-test-store-state'

const suite = installPaneConnectionSuite()

function restoredLeaf(leafId: string, ptyId: string) {
  return { restoredLeafId: leafId, restoredPtyIdByLeafId: { [leafId]: ptyId } }
}

/** The store of a tab whose only leaf is bound to `ptyId`. */
function seedSingleLeafTab(leafId: string, ptyId: string): void {
  suite.state = {
    ...suite.state,
    tabsByWorktree: { 'wt-1': [{ id: 'tab-1', ptyId }] },
    ptyIdsByTabId: { 'tab-1': [ptyId] },
    terminalLayoutsByTabId: {
      'tab-1': {
        root: { type: 'leaf', leafId },
        activeLeafId: leafId,
        expandedLeafId: null,
        ptyIdsByLeafId: { [leafId]: ptyId }
      }
    }
  } as StoreState
}

function paneTransports(entries: [number, MockTransport][] = []) {
  return { current: new Map<number, MockTransport>(entries) }
}

/** Connects a pane of a `paneId`-pane manager and hands back the deps it was given. */
async function connect(overrides: Record<string, unknown> = {}, paneId = 1) {
  const pane = createPane(paneId)
  const manager = createManager(paneId)
  const deps = suite.deps(overrides)
  const binding = await connectMockPanePty(pane, manager, deps)
  return { pane, deps, binding }
}

function announceSpawn(ptyId: string): void {
  const onPtySpawn = suite.transportOptions[0]?.onPtySpawn as ((id: string) => void) | undefined
  onPtySpawn?.(ptyId)
}

/** A connect that reattaches the named session and otherwise announces a fresh spawn. */
function queueSpawning(freshPtyId: string, reattaches: boolean): MockTransport {
  const transport = suite.queue()
  transport.connect.mockImplementation(async (opts: { sessionId?: string }) => {
    if (opts.sessionId) {
      return reattaches ? { id: opts.sessionId } : undefined
    }
    announceSpawn(freshPtyId)
    return freshPtyId
  })
  return transport
}

function liveEagerBuffer(livePtyId: string): void {
  vi.mocked(getEagerPtyBufferHandle).mockImplementation((ptyId: string) =>
    ptyId === livePtyId ? { flush: () => '', dispose: () => {} } : undefined
  )
}

describe('connectPanePty reattach and binding ownership', () => {
  it('reattaches a remounted split pane to its restored leaf PTY instead of the tab-level PTY', async () => {
    const transport = suite.queue()

    const { deps } = await connect(restoredLeaf(LEAF_2, 'leaf-pty-2'), 2)

    // Deferred reattach uses connect({ sessionId }) so createOrAttach runs at the pane's real size.
    expect(transport.connect).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'leaf-pty-2' })
    )
    expect(transport.attach).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(deps.syncPanePtyLayoutBinding).toHaveBeenCalledWith(2, 'leaf-pty-2')
    // A pane that outlived the app reaches its PTY only through this reattach, so the
    // stale-account sweep must be queued here too — the fresh-spawn chokepoint never runs.
    expect(ptyConnectionTestMocks.notifyCodexPaneBoundForStaleSweep).toHaveBeenCalledWith(
      'leaf-pty-2'
    )
  })

  it('publishes async layout bindings by the pane leaf, not a remapped numeric id', async () => {
    suite.queue()
    const syncPanePtyLayoutBindingForLeaf = vi.fn()
    const manager = createManager(1)
    // A successor manager can reuse the numeric slot for a different leaf
    // while an older callback is still settling.
    manager.getPanes.mockReturnValue([{ id: 1, leafId: LEAF_2 }])

    const deps = suite.deps({ syncPanePtyLayoutBindingForLeaf })
    await connectMockPanePty(createPane(1), manager, deps)
    await flushAsyncTicks(12)

    expect(syncPanePtyLayoutBindingForLeaf).toHaveBeenCalledWith(LEAF_1, 'tab-pty', 1)
    expect(deps.syncPanePtyLayoutBinding).not.toHaveBeenCalled()
  })

  it('does not publish a stale layout callback after a successor transport takes the pane slot', async () => {
    const reattach = createDeferred<{ id: string; isReattach: true }>()
    const staleTransport = suite.queue(createMockTransport('terminal-old'))
    staleTransport.connect.mockImplementation(async () => reattach.promise)
    const syncPanePtyLayoutBindingForLeaf = vi.fn()
    const paneTransportsRef = paneTransports()

    const { pane } = await connect({
      paneTransportsRef,
      syncPanePtyLayoutBindingForLeaf,
      ...restoredLeaf(LEAF_1, 'terminal-old')
    })
    await flushAsyncTicks(8)
    const callsBeforeReplacement = syncPanePtyLayoutBindingForLeaf.mock.calls.length
    paneTransportsRef.current.set(pane.id, createMockTransport('terminal-successor'))
    reattach.resolve({ id: 'terminal-new', isReattach: true })
    await flushAsyncTicks(16)

    expect(syncPanePtyLayoutBindingForLeaf).toHaveBeenCalledTimes(callsBeforeReplacement)
  })

  it('does not clear a successor pane error from a stale stream callback', async () => {
    const staleTransport = suite.queue(createMockTransport('terminal-old'))
    let callbacks: ConnectCallbacks | undefined
    staleTransport.connect.mockImplementation(async (options) => {
      callbacks = options.callbacks
      return { id: 'terminal-old', isReattach: true }
    })
    const paneTransportsRef = paneTransports()
    const onPtyErrorCleared = vi.fn()

    await connect({ paneTransportsRef, onPtyErrorClearedRef: { current: onPtyErrorCleared } })
    await flushAsyncTicks(12)
    expect(callbacks?.onErrorCleared).toBeDefined()

    paneTransportsRef.current.set(1, createMockTransport('terminal-successor'))
    callbacks?.onErrorCleared?.('stale stream')

    expect(onPtyErrorCleared).not.toHaveBeenCalled()
  })

  it('does not clear a successor pane error when a stale binding is disposed', async () => {
    suite.queue(createMockTransport('terminal-old'))
    const paneTransportsRef = paneTransports()
    const onPtyErrorCleared = vi.fn()

    const { binding } = await connect({
      paneTransportsRef,
      onPtyErrorClearedRef: { current: onPtyErrorCleared }
    })
    await flushAsyncTicks(12)

    paneTransportsRef.current.set(1, createMockTransport('terminal-successor'))
    binding.dispose()

    expect(onPtyErrorCleared).not.toHaveBeenCalled()
  })

  it('does not spend queued startup from a stale spawn callback', async () => {
    suite.queue()
    const paneTransportsRef = paneTransports()
    const onQueuedStartupSpawned = vi.fn()
    const startup = { command: 'echo queued-startup' }
    const { binding } = await connect({ paneTransportsRef, startup, onQueuedStartupSpawned })
    await flushAsyncTicks(12)

    paneTransportsRef.current.set(1, createMockTransport('terminal-successor'))
    announceSpawn('stale-pty')

    expect(onQueuedStartupSpawned).not.toHaveBeenCalled()
    binding.dispose()
  })

  it('resizes a reattached PTY to the current grid when the pane narrows before reattach resolves', async () => {
    const reattach = createDeferred<void>()
    let currentPtyId: string | null = null
    const transport = suite.queue()
    transport.getPtyId.mockImplementation(() => currentPtyId)
    transport.connect.mockImplementation(async ({ sessionId }: { sessionId?: string }) => {
      currentPtyId = sessionId ?? null
      await reattach.promise
      return sessionId ? { id: sessionId } : null
    })
    const pane = createPane(2)
    pane.terminal.cols = 133
    pane.terminal.rows = 63
    let proposedGrid = { cols: 133, rows: 63 }
    pane.fitAddon.proposeDimensions = vi.fn(() => proposedGrid)
    pane.fitAddon.fit = vi.fn(() => {
      pane.terminal.cols = proposedGrid.cols
      pane.terminal.rows = proposedGrid.rows
    })

    await connectSuitePane(suite, restoredLeaf(LEAF_2, 'leaf-pty-2'), pane, createManager(2))

    expect(transport.connect).toHaveBeenCalledWith(
      expect.objectContaining({ cols: 133, rows: 63, sessionId: 'leaf-pty-2' })
    )

    proposedGrid = { cols: 65, rows: 63 }
    reattach.resolve()
    await flushAsyncTicks()

    expect(transport.resize).toHaveBeenCalledWith(65, 63)
    expect(transport.resize).toHaveBeenLastCalledWith(65, 63, { claim: true })
  })

  /** A reattach of 'terminal-old' held open while a successor transport claims the pane slot. */
  async function supersedeHeldReattach() {
    const reattach = createDeferred<
      { id: string; isReattach: true; sessionExpired?: boolean } | undefined
    >()
    const staleTransport = suite.queue()
    let stalePtyId: string | null = 'terminal-old'
    staleTransport.getPtyId.mockImplementation(() => stalePtyId)
    staleTransport.connect.mockImplementation(async () => {
      stalePtyId = 'terminal-new'
      return reattach.promise
    })
    const paneTransportsRef = paneTransports()
    const { pane, deps } = await connect({
      paneTransportsRef,
      ...restoredLeaf(LEAF_1, 'terminal-old')
    })
    await flushAsyncTicks(4)
    expect(staleTransport.connect).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'terminal-old' })
    )
    paneTransportsRef.current.set(pane.id, createMockTransport('terminal-current'))
    pane.container.dataset.ptyId = 'terminal-current'
    const unbindStalePty = (): void => {
      stalePtyId = null
    }
    return { reattach, pane, deps, unbindStalePty }
  }

  it('does not let a stale pane transport publish a completed reattach', async () => {
    const { reattach, pane, deps } = await supersedeHeldReattach()
    reattach.resolve({ id: 'terminal-new', isReattach: true })
    await flushAsyncTicks(12)

    expect(pane.container.dataset.ptyId).toBe('terminal-current')
    expect(deps.updateTabPtyId).not.toHaveBeenCalled()
    expect(deps.syncPanePtyLayoutBinding).not.toHaveBeenCalledWith(1, 'terminal-new')
  })

  it.each([
    ['session-expired', { id: 'terminal-new', isReattach: true, sessionExpired: true }],
    ['no-pty', undefined]
  ] as const)(
    'does not let a stale pane transport clear ownership on %s',
    async (_label, result) => {
      const { reattach, pane, deps, unbindStalePty } = await supersedeHeldReattach()
      if (result === undefined) {
        unbindStalePty()
      }
      reattach.resolve(result)
      await flushAsyncTicks(12)

      expect(pane.container.dataset.ptyId).toBe('terminal-current')
      expect(deps.clearExitedPanePtyLayoutBinding).not.toHaveBeenCalled()
      expect(deps.clearTabPtyId).not.toHaveBeenCalled()
      expect(deps.syncPanePtyLayoutBinding).not.toHaveBeenCalledWith(1, null)
      expect(deps.syncPanePtyLayoutBinding).not.toHaveBeenCalledWith(1, 'terminal-new')
    }
  )

  it('accepts an explicit reattach id before the transport publishes its id', async () => {
    const reattach = createDeferred<{ id: string; isReattach: true }>()
    const transport = suite.queue()
    transport.getPtyId.mockImplementation(() => null)
    transport.connect.mockImplementation(async () => reattach.promise)

    const { pane, deps } = await connect(restoredLeaf(LEAF_1, 'terminal-old'))
    await flushAsyncTicks(4)
    reattach.resolve({ id: 'terminal-new', isReattach: true })
    await flushAsyncTicks(12)

    expect(pane.container.dataset.ptyId).toBe('terminal-new')
    expect(deps.updateTabPtyId).toHaveBeenCalledWith('tab-1', 'terminal-new', 'terminal-old')
    expect(deps.syncPanePtyLayoutBinding).toHaveBeenCalledWith(1, 'terminal-new')
  })

  it('does not replace a split sibling with the tab-level source PTY', async () => {
    // The source pane is still mounted while the parked tab's new split leaf
    // is hydrated. The daemon may report the split spawn as a reattach even
    // though this pane has no stale session id of its own.
    const splitTransport = suite.queue(createMockTransport('split-pty'))
    splitTransport.connect.mockResolvedValue({ id: 'split-pty', isReattach: true })
    const paneTransportsRef = paneTransports([[1, createMockTransport('tab-pty')]])
    seedSingleLeafTab(LEAF_1, 'tab-pty')
    suite.state.terminalLayoutsByTabId = {
      'tab-1': {
        root: {
          type: 'split',
          direction: 'vertical',
          first: { type: 'leaf', leafId: LEAF_1 },
          second: { type: 'leaf', leafId: LEAF_2 }
        },
        activeLeafId: LEAF_2,
        expandedLeafId: null,
        // The split leaf is intentionally unbound until its connect settles.
        ptyIdsByLeafId: { [LEAF_1]: 'tab-pty' }
      }
    }

    const { deps } = await connect({ paneTransportsRef }, 2)
    await flushAsyncTicks(20)

    expect(splitTransport.connect).toHaveBeenCalledWith(
      expect.not.objectContaining({ sessionId: expect.any(String) })
    )
    expect(deps.updateTabPtyId).toHaveBeenCalledWith('tab-1', 'split-pty')
    expect(deps.updateTabPtyId).not.toHaveBeenCalledWith('tab-1', 'split-pty', 'tab-pty')
    expect(suite.state.terminalLayoutsByTabId?.['tab-1']?.ptyIdsByLeafId).toEqual({
      [LEAF_1]: 'tab-pty',
      [LEAF_2]: 'split-pty'
    })
  })

  it('infers a replacement when the tab PTY is bound to this leaf', async () => {
    const splitTransport = suite.queue(createMockTransport('replacement-pty'))
    splitTransport.connect.mockResolvedValue({ id: 'replacement-pty', isReattach: true })
    // Keep this pane on the fresh-spawn path while retaining a tab-level
    // identity that is also bound to its leaf.
    const paneTransportsRef = paneTransports([[1, createMockTransport()]])
    seedSingleLeafTab(LEAF_2, 'terminal-old')

    const { deps } = await connect({ paneTransportsRef }, 2)
    await flushAsyncTicks(20)

    expect(deps.updateTabPtyId).toHaveBeenCalledWith('tab-1', 'replacement-pty', 'terminal-old')
    expect(suite.state.terminalLayoutsByTabId?.['tab-1']?.ptyIdsByLeafId).toEqual({
      [LEAF_2]: 'replacement-pty'
    })
  })

  it('adopts a live eager PTY and withholds snapshots after its renderer dies', async () => {
    // A live eager buffer means attach + replay, not reattach; otherwise first mount mis-routes
    // to daemon reattach and orphans the eager agent PTY.
    const eagerPtyId = 'auto-eager-pty'
    liveEagerBuffer(eagerPtyId)
    const transport = suite.queue()
    seedSingleLeafTab(LEAF_1, eagerPtyId)

    const { pane } = await connect(restoredLeaf(LEAF_1, eagerPtyId))
    await flushAsyncTicks()

    expect(transport.attach).toHaveBeenCalledWith(
      expect.objectContaining({ existingPtyId: eagerPtyId })
    )
    expect(pane.container.dataset.ptyId).toBe(eagerPtyId)
    expect(transport.connect).not.toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: eagerPtyId })
    )
    const { hasPtySerializer } = await import('./pty-buffer-serializer')
    expect(hasPtySerializer(eagerPtyId)).toBe(true)

    const serializeRequestHandler = vi.mocked(window.api.pty.onSerializeBufferRequest).mock
      .calls[0]?.[0]
    const { notifyUndeliverableWrite } =
      await import('@/lib/pane-manager/terminal-write-pipeline-health')
    notifyUndeliverableWrite(pane.terminal, 'replay-wedged')
    serializeRequestHandler?.({ requestId: 'dead-renderer', ptyId: eagerPtyId })
    await flushAsyncTicks()

    expect(window.api.pty.sendSerializedBuffer).toHaveBeenCalledWith('dead-renderer', null)
  })

  it('does not adopt another tab live eager PTY from a stale restored leaf binding', async () => {
    // Restored leaf bindings can outlive tab ownership: a global eager buffer proves the PTY is
    // alive, ptyIdsByTabId proves this tab owns it.
    const otherTabPtyId = 'other-tab-eager-pty'
    liveEagerBuffer(otherTabPtyId)
    const transport = suite.queue()
    transport.connect.mockImplementation(async (opts: { sessionId?: string }) =>
      opts.sessionId ? { id: opts.sessionId } : 'fresh-pty'
    )
    suite.state = {
      ...suite.state,
      tabsByWorktree: {
        'wt-1': [
          { id: 'tab-1', ptyId: 'tab-pty' },
          { id: 'tab-2', ptyId: otherTabPtyId }
        ]
      },
      ptyIdsByTabId: { 'tab-1': ['tab-pty'], 'tab-2': [otherTabPtyId] }
    }

    const { deps } = await connect(restoredLeaf(LEAF_1, otherTabPtyId))
    await flushAsyncTicks()

    expect(transport.attach).not.toHaveBeenCalledWith(
      expect.objectContaining({ existingPtyId: otherTabPtyId })
    )
    expect(transport.connect).not.toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: otherTabPtyId })
    )
    expect(deps.updateTabPtyId).not.toHaveBeenCalledWith('tab-1', otherTabPtyId)
  })

  it('fresh-spawns a shell into any PTY-less tab, so agent launches must never publish one', async () => {
    // #2989 depends on PTY-less tabs taking this legitimate fresh-shell path.
    const transport = queueSpawning('stray-shell-pty', true)
    // Reproduce the pre-fix gap between createTab and PTY binding.
    suite.state = {
      ...suite.state,
      tabsByWorktree: { 'wt-1': [{ id: 'tab-1', ptyId: null }] },
      ptyIdsByTabId: { 'tab-1': [] },
      terminalLayoutsByTabId: {
        'tab-1': {
          root: { type: 'leaf', leafId: LEAF_1 },
          activeLeafId: LEAF_1,
          expandedLeafId: null
        }
      },
      agentLaunchConfigByPaneKey: {
        [`tab-1:${LEAF_1}`]: {
          launchConfig: { agentCommand: 'claude', agentArgs: '', agentEnv: {} },
          identity: { agentType: 'claude' }
        }
      }
    } as StoreState

    const { deps } = await connect()
    await flushAsyncTicks()

    // Launch registration alone cannot identify a PTY to attach.
    expect(transport.connect).toHaveBeenCalledWith(
      expect.objectContaining({ url: '', cols: expect.any(Number) })
    )
    expect(deps.updateTabPtyId).toHaveBeenCalledWith('tab-1', 'stray-shell-pty')
  })

  it('spawns a fresh PTY when a restored daemon split session cannot reattach', async () => {
    const transport = queueSpawning('fresh-pty', false)

    const { deps } = await connect(restoredLeaf(LEAF_2, 'stale-pty'), 2)
    await Promise.resolve()
    await Promise.resolve()

    expect(transport.connect).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ sessionId: 'stale-pty' })
    )
    expect(transport.connect).toHaveBeenNthCalledWith(
      2,
      expect.not.objectContaining({ sessionId: expect.any(String) })
    )
    expect(deps.clearExitedPanePtyLayoutBinding).toHaveBeenCalledWith(2, 'stale-pty')
    expect(deps.clearTabPtyId).toHaveBeenCalledWith('tab-1', 'stale-pty')
    expect(deps.syncPanePtyLayoutBinding).toHaveBeenCalledWith(2, 'fresh-pty')
    expect(deps.updateTabPtyId).toHaveBeenCalledWith('tab-1', 'fresh-pty')
  })
})
