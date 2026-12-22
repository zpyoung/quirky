import { beforeEach, describe, expect, it, vi } from 'vitest'
import { connectSuitePane, installPaneConnectionSuite } from './pty-connection-pane-suite-fixture'
import { createDeferred, flushAsyncTicks } from './pty-connection-test-async'
import { connectMockPanePty } from './pty-connection-test-connect-mock-pane'
import {
  createManager,
  createMockTransport,
  createPane,
  type MockTransport
} from './pty-connection-test-pane-fixtures'

const { requestTerminalPaneRecovery } = vi.hoisted(() => ({
  requestTerminalPaneRecovery: vi.fn(async () => true)
}))

// Only the request is spied: connect still needs the real generation/instance registry.
vi.mock('./terminal-pane-recovery', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestTerminalPaneRecovery
}))

const suite = installPaneConnectionSuite()

async function connectAndSettle(overrides: Record<string, unknown> = {}, ticks = 20) {
  const binding = await connectSuitePane(suite, overrides)
  await flushAsyncTicks(ticks)
  return binding
}

describe('fresh spawn leaves a local pane unbound', () => {
  const unboundRecovery = expect.objectContaining({ reason: 'spawn-left-pane-unbound' })

  /** A spawn that produced nothing: no id returned and nothing bound after it. */
  function queueEmptySpawn(): MockTransport {
    const transport = suite.queue()
    transport.connect.mockImplementation(async () => null)
    return transport
  }

  function recordRecoverySettles() {
    const settleTerminalTabRecovery = vi.fn()
    suite.state = { ...suite.state, settleTerminalTabRecovery } as typeof suite.state
    return settleTerminalTabRecovery
  }

  it('remounts the pane when the spawn resolves without a PTY id', async () => {
    const transport = queueEmptySpawn()

    await connectAndSettle({ tabId: 'tab-unbound-spawn' }, 40)

    expect(transport.connect).toHaveBeenCalled()
    expect(requestTerminalPaneRecovery).toHaveBeenCalledWith(
      expect.objectContaining({
        tabId: 'tab-unbound-spawn',
        ptyId: null,
        reason: 'spawn-left-pane-unbound'
      })
    )
  })

  // #21195: connect() resolves empty while the remote transport still holds an armed retry.
  it('leaves recovery to a transport that owns its own retry', async () => {
    const transport = Object.assign(createMockTransport(), { ownsRecovery: vi.fn(() => true) })
    transport.connect.mockImplementation(async () => undefined)
    suite.queue(transport)

    await connectAndSettle({ tabId: 'tab-transport-retry' }, 40)

    expect(transport.connect).toHaveBeenCalled()
    expect(transport.ownsRecovery).toHaveBeenCalled()
    expect(requestTerminalPaneRecovery).not.toHaveBeenCalledWith(unboundRecovery)
  })

  it('does not remount when the spawn bound a PTY', async () => {
    suite.queue(createMockTransport('pty-bound'))

    await connectAndSettle({ tabId: 'tab-bound-spawn' }, 40)

    expect(requestTerminalPaneRecovery).not.toHaveBeenCalledWith(unboundRecovery)
  })

  // A remount for this reason heals by spawning, so it reaches no reattach settle point.
  // Unless binding a PTY reports the outcome, the attempt sits 'pending' and blocks the tab's
  // next recovery.
  it('settles the tab recovery attempt as a success when the spawn binds a PTY', async () => {
    const settle = recordRecoverySettles()
    suite.queue(createMockTransport('pty-bound'))

    await connectAndSettle({ tabId: 'tab-bound-spawn' }, 40)

    expect(settle).toHaveBeenCalledWith('tab-bound-spawn', 0, 'success')
  })

  // 'failed' is reported before the remount is asked for, so a spawn that keeps failing is
  // refused as a settled failure rather than retried on the cooldown.
  it('settles the attempt as failed before asking for the remount', async () => {
    const settle = recordRecoverySettles()
    queueEmptySpawn()

    await connectAndSettle({ tabId: 'tab-unbound-spawn' }, 40)

    expect(settle).toHaveBeenCalledWith('tab-unbound-spawn', 0, 'failed')
    expect(settle.mock.invocationCallOrder[0]).toBeLessThan(
      requestTerminalPaneRecovery.mock.invocationCallOrder[0]
    )
  })
})

describe('connectPanePty split cwd resolution', () => {
  async function connectAwaitingCwd() {
    const cwd = createDeferred<string>()
    const transport = suite.queue(createMockTransport('pty-1'))
    const binding = await connectAndSettle({ cwdPromise: cwd.promise })
    return { cwd, transport, binding }
  }

  it('waits for inherited cwd before fresh spawn and applies the resolved directory', async () => {
    const { cwd, transport, binding } = await connectAwaitingCwd()

    expect(suite.transportOptions[0]?.bufferInputUntilConnect).toBe(true)
    expect(transport.connect).not.toHaveBeenCalled()

    cwd.resolve('/resolved/source-cwd')
    await flushAsyncTicks(20)

    expect(suite.transportOptions[0]?.cwd).toBe('/resolved/source-cwd')
    expect(transport.connect).toHaveBeenCalledOnce()
    binding.dispose()
  })

  it('cancels the pending spawn when the split closes before cwd resolution', async () => {
    const { cwd, transport, binding } = await connectAwaitingCwd()
    binding.dispose()

    cwd.resolve('/resolved/too-late')
    await flushAsyncTicks(20)

    expect(transport.connect).not.toHaveBeenCalled()
  })
})

// The queued startup command is spent through onQueuedStartupSpawned, and both when it fires and
// how often are load-bearing: before the pty is bound it unmounts the pane mid-spawn (the entry
// holds its worktree out of the force-park), and on a later respawn it drops a command queued
// after the first launch (STA-4876).
describe('connectPanePty queued startup consume', () => {
  const startup = { command: 'echo queued' }

  function announceSpawn(ptyId: string): void {
    const onPtySpawn = suite.transportOptions[0]?.onPtySpawn as ((id: string) => void) | undefined
    onPtySpawn?.(ptyId)
  }

  it('spends the queued startup only after the pty is bound to the tab', async () => {
    const transport = suite.queue()
    transport.connect.mockImplementation(async () => {
      announceSpawn('fresh-pty')
      return 'fresh-pty'
    })
    const callOrder: string[] = []

    await connectAndSettle({
      startup,
      updateTabPtyId: vi.fn(() => callOrder.push('updateTabPtyId')),
      onQueuedStartupSpawned: vi.fn(() => callOrder.push('onQueuedStartupSpawned'))
    })

    expect(callOrder).toContain('onQueuedStartupSpawned')
    expect(callOrder.indexOf('updateTabPtyId')).toBeGreaterThanOrEqual(0)
    expect(callOrder.indexOf('updateTabPtyId')).toBeLessThan(
      callOrder.indexOf('onQueuedStartupSpawned')
    )
  })

  it('leaves the queued startup unspent when the spawn never reaches onPtySpawn', async () => {
    // A retired/reattached spawn resolves without ever announcing a fresh pty.
    suite.queue().connect.mockImplementation(async () => undefined)
    const onQueuedStartupSpawned = vi.fn()

    await connectAndSettle({ startup, onQueuedStartupSpawned })

    // The next mount must still find the command queued, or it is lost for good.
    expect(onQueuedStartupSpawned).not.toHaveBeenCalled()
  })

  it('keeps a throwing consume from escaping into the spawn', async () => {
    // onPtySpawn runs inside the connect promise, so anything it throws rejects that promise and
    // strands the pane with no pty, far worse than the stale queued entry it exists to clear.
    let escapedIntoSpawn = false
    suite.queue().connect.mockImplementation(async () => {
      try {
        announceSpawn('fresh-pty')
      } catch {
        escapedIntoSpawn = true
        return undefined
      }
      return 'fresh-pty'
    })
    const updateTabPtyId = vi.fn()

    await connectAndSettle({
      startup,
      updateTabPtyId,
      onQueuedStartupSpawned: vi.fn(() => {
        throw new Error('store blew up')
      })
    })

    expect(escapedIntoSpawn).toBe(false)
    expect(updateTabPtyId).toHaveBeenCalled()
  })
})

// A relay-era `ssh:` row that has not converted to its managed runtime yet.
describe('a pane on an unconverted SSH row', () => {
  beforeEach(() => {
    suite.state = {
      ...suite.state,
      tabsByWorktree: { 'wt-1': [{ id: 'tab-1', ptyId: null }] },
      repos: [{ id: 'repo1', connectionId: 'conn-1' }],
      sshConnectionStates: new Map([['conn-1', { status: 'disconnected' }]])
    }
  })

  function sshApi() {
    return {
      connect: vi.mocked(window.api.ssh.connect),
      needsPassphrasePrompt: vi.mocked(window.api.ssh.needsPassphrasePrompt)
    }
  }

  async function mountUnservedPane(paneId = 1) {
    const deps = suite.deps()
    const pane = createPane(paneId)
    const binding = await connectMockPanePty(pane, createManager(paneId), deps)
    return { pane, deps, binding }
  }

  it('never spawns or attaches, and dials the target once on mount', async () => {
    const { deps } = await mountUnservedPane()
    await flushAsyncTicks(10)

    expect(suite.transportOptions).toEqual([])
    expect(sshApi().connect).toHaveBeenCalledExactlyOnceWith({
      targetId: 'conn-1',
      automatic: true
    })
    expect(deps.onPtyErrorRef.current).not.toHaveBeenCalled()
  })

  it('dials once for every pane of the target while a connect is in flight', async () => {
    const connect = createDeferred<null>()
    sshApi().connect.mockReturnValueOnce(connect.promise)

    // Both mount before either passphrase probe answers, so both reach the in-flight check.
    await Promise.all([mountUnservedPane(1), mountUnservedPane(2)])
    await flushAsyncTicks(10)

    expect(sshApi().connect).toHaveBeenCalledOnce()
    connect.resolve(null)
  })

  it('waits for the user on a passphrase target', async () => {
    sshApi().needsPassphrasePrompt.mockResolvedValue(true)

    await mountUnservedPane()
    await flushAsyncTicks(10)

    expect(sshApi().connect).not.toHaveBeenCalled()
  })

  it('does not dial a removed target or one that is already connected', async () => {
    suite.state = { ...suite.state, sshTargetLabels: new Map() }
    await mountUnservedPane(1)
    suite.state = {
      ...suite.state,
      sshTargetLabels: undefined,
      sshConnectionStates: new Map([['conn-1', { status: 'connected' }]])
    }
    await mountUnservedPane(2)
    await flushAsyncTicks(10)

    expect(sshApi().needsPassphrasePrompt).not.toHaveBeenCalled()
    expect(sshApi().connect).not.toHaveBeenCalled()
  })

  it('does not dial after the pane is disposed during the passphrase probe', async () => {
    const probe = createDeferred<boolean>()
    sshApi().needsPassphrasePrompt.mockReturnValueOnce(probe.promise)

    const { binding } = await mountUnservedPane()
    await flushAsyncTicks(3)
    binding.dispose()
    probe.resolve(false)
    await flushAsyncTicks(10)

    expect(sshApi().connect).not.toHaveBeenCalled()
  })

  it('reports a failed dial on the pane', async () => {
    sshApi().connect.mockRejectedValueOnce(new Error('host unreachable'))

    const { deps } = await mountUnservedPane()
    await flushAsyncTicks(10)

    expect(deps.onPtyErrorRef.current).toHaveBeenCalledWith(
      expect.any(Number),
      'SSH connection failed: host unreachable'
    )
  })

  it('leaves recovery to the overlay when typed input cannot be delivered', async () => {
    const { pane } = await mountUnservedPane()
    await flushAsyncTicks(10)

    vi.mocked(pane.terminal.onData).mock.calls[0]?.[0]('ls\r')
    await flushAsyncTicks(10)

    expect(requestTerminalPaneRecovery).not.toHaveBeenCalled()
  })
})
