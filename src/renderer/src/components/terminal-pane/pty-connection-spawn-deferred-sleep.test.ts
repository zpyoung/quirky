import { describe, expect, it, vi } from 'vitest'
import { makePaneKey } from '../../../../shared/stable-pane-id'
import { connectSuitePane, installPaneConnectionSuite } from './pty-connection-pane-suite-fixture'
import { flushAsyncTicks } from './pty-connection-test-async'
import {
  createMockTransport,
  createPane,
  type MockTransport
} from './pty-connection-test-pane-fixtures'

const { canResumeHostAutomaticRestores, resumeHostAutomaticRestores } = vi.hoisted(() => ({
  canResumeHostAutomaticRestores: vi.fn(async () => true),
  resumeHostAutomaticRestores: vi.fn(async () => {})
}))

vi.mock('@/runtime/resume-host-automatic-restores', () => ({
  canResumeHostAutomaticRestores,
  resumeHostAutomaticRestores
}))

const drain = vi.hoisted(() => ({
  queued: new Map<string, () => Promise<boolean>>()
}))

vi.mock('@/lib/pane-spawn-deferral-drain', () => ({
  queueDeferredRestoreRetry: (
    paneKey: string,
    _env: string | null,
    retry: () => Promise<boolean>
  ) => drain.queued.set(paneKey, retry),
  cancelDeferredRestoreRetry: (paneKey: string) => drain.queued.delete(paneKey)
}))

vi.mock('./terminal-pane-recovery', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestTerminalPaneRecovery: vi.fn(async () => {})
}))

const RESUME = { key: 'session_id', id: 'provider-session-1' } as const
const RESUME_STARTUP = {
  command: "claude '--resume' 'provider-session-1'",
  launchAgent: 'claude',
  resumeProviderSession: RESUME
}

const suite = installPaneConnectionSuite((target) => {
  drain.queued.clear()
  target.state.rememberSleepingAgentSession = vi.fn((record: { paneKey: string }) => {
    target.state.sleepingAgentSessionsByPaneKey[record.paneKey] ??= record
  })
  target.state.pendingStartupByTabId = {}
  target.state.automaticAgentResumeClaimsByTabId = {}
})

function freshSpawns(transport: MockTransport): Record<string, unknown>[] {
  return transport.connect.mock.calls.flatMap((call: unknown[]) => {
    const [options] = call
    return typeof options === 'object' && options !== null && !('sessionId' in options)
      ? [{ ...options }]
      : []
  })
}

function deferringTransport(reason = 'live_cap'): MockTransport {
  const transport = createMockTransport(null)
  transport.connect.mockImplementation(
    async (opts: {
      sessionId?: string
      callbacks?: { onSpawnDeferred?: (reason: string) => void }
    }) => {
      // Why: the fixture tab names a PTY that is gone, so only the fresh restore reaches the gate.
      if (!opts.sessionId) {
        opts.callbacks?.onSpawnDeferred?.(reason)
      }
      return undefined
    }
  )
  return transport
}

/** Connects a pane resuming RESUME whose restore the host answers with a deferral. */
async function connectDeferredPane(
  options: { visible?: boolean; reason?: string; startup?: Record<string, unknown> } = {}
) {
  const { getPaneSpawnDeferral, isPaneSpawnDeferred } =
    await import('@/lib/pane-spawn-deferral-registry')
  const transport = suite.queue(deferringTransport(options.reason))
  const pane = createPane(1)
  const paneKey = makePaneKey('tab-1', pane.leafId)
  const isVisibleRef = { current: options.visible ?? false }
  const onPtyError = vi.fn()
  const binding = await connectSuitePane(
    suite,
    {
      isVisibleRef,
      onPtyErrorRef: { current: onPtyError },
      startup: options.startup ?? RESUME_STARTUP
    },
    pane
  )
  await flushAsyncTicks(20)
  const deferral = () => getPaneSpawnDeferral(paneKey)
  return { transport, paneKey, isVisibleRef, onPtyError, binding, deferral, isPaneSpawnDeferred }
}

async function openPane(pane: {
  isVisibleRef: { current: boolean }
  binding: { noteVisibilityResume: () => void }
}): Promise<void> {
  pane.isVisibleRef.current = true
  pane.binding.noteVisibilityResume()
  await flushAsyncTicks(20)
}

describe('connectPanePty: a restore the host kept asleep', () => {
  it('keeps the pane sleeping with its resume handle and resumes it when opened', async () => {
    const pane = await connectDeferredPane({
      startup: { ...RESUME_STARTUP, launchConfig: { agentArgs: '', agentEnv: {} } }
    })
    const { transport, paneKey } = pane

    expect(freshSpawns(transport)).toEqual([
      expect.objectContaining({ resumeSpawnIntent: 'automatic-restore' })
    ])
    expect(pane.deferral()?.reason).toBe('live_cap')
    expect(suite.state.sleepingAgentSessionsByPaneKey[paneKey]).toMatchObject({
      paneKey,
      agent: 'claude',
      providerSession: RESUME,
      origin: 'quit',
      restoreOnTabOpenOnly: true
    })
    expect(pane.onPtyError).not.toHaveBeenCalled()

    transport.connect.mockImplementation(async () => 'resumed-pty')
    await openPane(pane)

    expect(freshSpawns(transport)).toHaveLength(2)
    expect(freshSpawns(transport)[1]).toMatchObject({ resumeSpawnIntent: 'user-resume' })
    expect(pane.deferral()).toBeUndefined()
    pane.binding.dispose()
  })

  it.each(['room', 'close', 'new sleep'] as const)(
    'retries the same restored terminal after refusal until %s',
    async (ending) => {
      const { getPaneSpawnDeferral } = await import('@/lib/pane-spawn-deferral-registry')
      const pane = createPane(1)
      const paneKey = makePaneKey('tab-1', pane.leafId)
      const sessionId = 'wt-1@@saved-terminal'
      const record = {
        paneKey,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        agent: 'claude',
        providerSession: RESUME,
        prompt: '',
        state: 'done',
        capturedAt: 1,
        updatedAt: 1,
        origin: 'worktree-sleep'
      }
      suite.state.sleepingAgentSessionsByPaneKey[paneKey] = record
      suite.state.tabsByWorktree['wt-1'] = [{ id: 'tab-1', ptyId: sessionId }]
      const overrides = {
        isVisibleRef: { current: true },
        restoredLeafId: pane.leafId,
        restoredPtyIdByLeafId: { [pane.leafId]: sessionId }
      }
      const transport = createMockTransport()
      transport.connect.mockImplementationOnce(async ({ callbacks }) => {
        callbacks?.onSpawnDeferred?.('live_cap')
        return undefined
      })
      suite.queue(transport)
      const binding = await connectSuitePane(suite, overrides, pane)
      try {
        await flushAsyncTicks(20)
        expect(getPaneSpawnDeferral(paneKey)?.reason).toBe('live_cap')
        expect(suite.state.sleepingAgentSessionsByPaneKey[paneKey]).toBe(record)
        expect(freshSpawns(transport)).toEqual([])
        transport.connect.mockRejectedValueOnce(new Error('host control socket closed'))
        await expect(drain.queued.get(paneKey)?.()).resolves.toBe(false)
        expect(getPaneSpawnDeferral(paneKey)?.reason).toBe('live_cap')

        const wake = drain.queued.get(paneKey)
        if (ending === 'close') {
          binding.dispose()
        } else if (ending === 'new sleep') {
          suite.state.sleepingAgentSessionsByPaneKey[paneKey] = {
            ...record,
            capturedAt: 2,
            updatedAt: 2
          }
        } else {
          transport.connect.mockImplementationOnce(async () => {
            transport.getPtyId.mockReturnValue(sessionId)
            return { id: sessionId }
          })
        }
        await expect(wake?.()).resolves.toBe(ending === 'room')
        expect(getPaneSpawnDeferral(paneKey)).toBeUndefined()
        expect(transport.connect).toHaveBeenCalledTimes(ending === 'room' ? 3 : 2)
        for (const [options] of transport.connect.mock.calls) {
          expect(options).toMatchObject({
            sessionId,
            resumeProviderSession: RESUME
          })
        }
        expect(transport.connect.mock.calls[1]?.[0]).toMatchObject({
          resumeSpawnIntent: 'automatic-restore'
        })
      } finally {
        binding.dispose()
      }
    }
  )

  it('resumes a hidden pane in the background once the host has room, as an automatic restore', async () => {
    const pane = await connectDeferredPane()
    const { transport, paneKey } = pane
    const retry = drain.queued.get(paneKey)
    expect(retry).toBeTypeOf('function')

    // Still capped: deferred again, and queued again for a later turn.
    await expect(retry?.()).resolves.toBe(false)
    await flushAsyncTicks(20)
    expect(pane.deferral()?.reason).toBe('live_cap')
    expect(drain.queued.has(paneKey)).toBe(true)

    transport.connect.mockImplementation(async () => 'resumed-pty')
    await expect(drain.queued.get(paneKey)?.()).resolves.toBe(true)
    await flushAsyncTicks(20)
    expect(freshSpawns(transport)).toHaveLength(3)
    expect(freshSpawns(transport)[2]).toMatchObject({ resumeSpawnIntent: 'automatic-restore' })
    expect(pane.deferral()).toBeUndefined()
    pane.binding.dispose()
  })

  it('stops the background retry when the pane is opened or closed', async () => {
    const pane = await connectDeferredPane()
    expect(drain.queued.has(pane.paneKey)).toBe(true)
    pane.binding.dispose()
    expect(drain.queued.has(pane.paneKey)).toBe(false)
  })

  it('does not remount a deferred pane, which would only be deferred again', async () => {
    const { requestTerminalPaneRecovery } = await import('./terminal-pane-recovery')
    const pane = await connectDeferredPane()

    expect(pane.deferral()?.reason).toBe('live_cap')
    expect(requestTerminalPaneRecovery).not.toHaveBeenCalled()
    pane.binding.dispose()
    expect(pane.deferral()).toBeUndefined()
  })

  it('does not resume a session that meanwhile started in another tab', async () => {
    const pane = await connectDeferredPane()
    expect(pane.deferral()).toBeDefined()

    const otherLeaf = '22222222-2222-4222-8222-222222222222'
    suite.state.agentStatusByPaneKey[makePaneKey('tab-2', otherLeaf)] = {
      paneKey: makePaneKey('tab-2', otherLeaf),
      agentType: 'claude',
      providerSession: RESUME,
      state: 'working'
    }
    suite.state = {
      ...suite.state,
      ptyIdsByTabId: { ...suite.state.ptyIdsByTabId, 'tab-2': ['pty-elsewhere'] },
      terminalLayoutsByTabId: {
        ...suite.state.terminalLayoutsByTabId,
        'tab-2': {
          root: { type: 'leaf', leafId: otherLeaf },
          activeLeafId: otherLeaf,
          expandedLeafId: null
        }
      }
    }
    await openPane(pane)

    expect(freshSpawns(pane.transport)).toHaveLength(1)
    expect(pane.deferral()).toBeUndefined()
    pane.binding.dispose()
  })

  it('stays the owner while its retry is in flight, then hands over to the PTY', async () => {
    const pane = await connectDeferredPane()

    let bind: (ptyId: string) => void = () => {}
    pane.transport.connect.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          bind = resolve
        })
    )
    pane.isVisibleRef.current = true
    pane.binding.noteVisibilityResume()
    await flushAsyncTicks(5)

    expect(pane.isPaneSpawnDeferred(pane.paneKey)).toBe(true)
    expect(pane.deferral()?.resuming).toBe(true)
    bind('resumed-pty')
    await flushAsyncTicks(20)
    expect(pane.isPaneSpawnDeferred(pane.paneKey)).toBe(false)
    pane.binding.dispose()
  })

  it('does not resume a session another tab has already queued', async () => {
    const pane = await connectDeferredPane()
    suite.state.pendingStartupByTabId = {
      'tab-9': { command: 'claude', launchAgent: 'claude', resumeProviderSession: RESUME }
    }
    await openPane(pane)

    expect(freshSpawns(pane.transport)).toHaveLength(1)
    pane.binding.dispose()
  })

  it('offers to clear a crash pause on the host, then resumes the pane', async () => {
    const pane = await connectDeferredPane({ visible: true, reason: 'paused' })

    expect(canResumeHostAutomaticRestores).toHaveBeenCalledWith(null)
    // A crash pause waits for the user; nothing retries it in the background.
    expect(drain.queued.has(pane.paneKey)).toBe(false)
    const offer = pane.deferral()?.resumeAutomaticRestores
    expect(offer).toBeTypeOf('function')
    pane.transport.connect.mockImplementation(async () => 'resumed-pty')
    offer?.()
    await flushAsyncTicks(20)

    expect(resumeHostAutomaticRestores).toHaveBeenCalledWith(null)
    expect(freshSpawns(pane.transport)).toHaveLength(2)
    expect(pane.deferral()).toBeUndefined()
    pane.binding.dispose()
  })
})
