import {
  calledMethods,
  queuedReplies,
  rpcError,
  rpcOk,
  sessionRequest,
  sessionMocks as mocks,
  snapshotReply,
  type RuntimeCallMock
} from './web-runtime-session-module-mocks-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as RuntimeRpcClient from './runtime-rpc-client'
import {
  activateWebRuntimeSessionTab,
  closeWebRuntimeSessionTab,
  replayWebSessionTabCloses
} from './web-runtime-session-tab-lifecycle'
import {
  holdWebSessionCloseForReplay,
  resetWebSessionCloseReplaysForTests,
  takeDueWebSessionCloseReplays
} from './web-session-close-replay'
import { appPairedTerminalTabCloseIntentStore as INTENTS } from './paired-terminal-tab-close-intent-store'
import { replaceRuntimeEnvironmentRevisions } from './runtime-environment-revision'
import { createPairedTerminalTabCloseIntentTestStore } from '../store/terminals/paired-terminal-tab-close-intent.test-fixture'
import {
  peekWebSessionFocusIntent,
  resetWebSessionFocusIntentForTests
} from './web-session-focus-intent'
import {
  isWebSessionCloseIntentPending,
  recordWebSessionCloseIntent,
  resetWebSessionCloseIntentForTests
} from './web-session-close-intent'
import { WEB_SESSION_TAB_RPC_TIMEOUT_MS } from './web-session-tab-rpc-timeout'
import { toHostSessionTabId } from '../../../shared/terminal-surface-id'
import { toRuntimeWorktreeSelector } from './runtime-worktree-selector'
import { ENVIRONMENT_ID, WORKTREE_ID, makeSnapshot } from './web-runtime-session-test-harness'
import { stubRuntimeEnvironmentBridge } from './runtime-environment-bridge-fixture'
import {
  SESSION_TAB_CLOSE_FORCE_RUNTIME_CAPABILITY,
  SESSION_TAB_CLOSE_REPLAY_REASON_RUNTIME_CAPABILITY
} from '../../../shared/session-tabs-runtime-capabilities'

const supportsCapability = vi.hoisted(() => vi.fn())

vi.mock('./runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpcClient>()),
  runtimeEnvironmentSupportsCapability: supportsCapability
}))

const OWNER = { environmentId: ENVIRONMENT_ID }
const WORKTREE = `id:${WORKTREE_ID}`
const HOST_TAB = 'host-browser-unified'
const LIFECYCLE = {
  reason: 'pty-exit' as const,
  publicationEpoch: 'epoch-1',
  terminalHandle: 'term-1'
}

function useSessionTabStore(): void {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('__QUIRKY_WEB_CLIENT__', true)
    supportsCapability.mockResolvedValue(false)
    const intents = createPairedTerminalTabCloseIntentTestStore()
    mocks.getState.mockImplementation(() => ({
      settings: { activeRuntimeEnvironmentId: ENVIRONMENT_ID },
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      activeTabIdByWorktree: {},
      activeGroupIdByWorktree: {},
      setActiveWorktree: mocks.setActiveWorktree,
      ...intents.getState()
    }))
    mocks.resolveHostSessionTabIdForWebSessionTab.mockImplementation(
      (_state, args: { tabId: string }) =>
        args.tabId === 'local-browser-unified' ? HOST_TAB : null
    )
    // Store patches must run their updater so snapshot reconciliation is observable.
    mocks.setState.mockImplementation((updater: (state: unknown) => unknown) => {
      updater({ state: 'before', activeWorktreeId: WORKTREE_ID })
    })
    mocks.applyWebSessionTabsSnapshot.mockReturnValue({ state: 'after' })
  })

  afterEach(() => {
    resetWebSessionFocusIntentForTests()
    resetWebSessionCloseIntentForTests()
    resetWebSessionCloseReplaysForTests()
    vi.unstubAllGlobals()
  })
}

function bridge(call: RuntimeCallMock): RuntimeCallMock {
  stubRuntimeEnvironmentBridge({ call })
  return call
}

/** The host answers the close with `reply`, then lists an empty session. */
function closeAnswered(reply: unknown): RuntimeCallMock {
  return bridge(queuedReplies(reply, snapshotReply()))
}

function closeTab(
  overrides: Partial<Parameters<typeof closeWebRuntimeSessionTab>[0]> = {}
): ReturnType<typeof closeWebRuntimeSessionTab> {
  return closeWebRuntimeSessionTab({
    worktreeId: WORKTREE_ID,
    tabId: 'local-browser-unified',
    reason: 'user',
    ...overrides
  })
}

function isHidden(hostTabId = HOST_TAB, at = Date.now()): boolean {
  return isWebSessionCloseIntentPending(OWNER, WORKTREE_ID, hostTabId, at)
}

function takeDueReplays() {
  return takeDueWebSessionCloseReplays(INTENTS, ENVIRONMENT_ID, WORKTREE_ID, new Set([HOST_TAB]))
}

function expectAuthorityRestored(): void {
  expect(mocks.acceptReplayedWebSessionTabsSnapshot).toHaveBeenCalledWith(
    ENVIRONMENT_ID,
    WORKTREE_ID
  )
}

function focusIntent() {
  return peekWebSessionFocusIntent(OWNER, WORKTREE_ID)
}

describe('web runtime session tab actions', () => {
  useSessionTabStore()

  it('maps mirrored local browser unified ids for activate and close', async () => {
    const runtimeCall = bridge(queuedReplies(rpcOk(), rpcOk(), snapshotReply()))

    await expect(
      activateWebRuntimeSessionTab({ worktreeId: WORKTREE_ID, tabId: 'local-browser-unified' })
    ).resolves.toBe(true)
    await expect(closeTab()).resolves.toBe('applied')

    expect(runtimeCall).toHaveBeenNthCalledWith(
      1,
      sessionRequest('session.tabs.activate', {
        worktree: WORKTREE,
        tabId: HOST_TAB,
        notifyClients: false,
        navigation: 'caller',
        intent: 'user'
      })
    )
    expect(runtimeCall).toHaveBeenNthCalledWith(
      2,
      sessionRequest('session.tabs.close', { worktree: WORKTREE, tabId: HOST_TAB, reason: 'user' })
    )
    expect(runtimeCall).toHaveBeenNthCalledWith(
      3,
      sessionRequest('session.tabs.list', { worktree: WORKTREE })
    )
    expect(mocks.applyWebSessionTabsSnapshot).toHaveBeenCalled()
  })

  it('carries the picked split pane and the visible tab guard to the owner and focus intent', async () => {
    mocks.resolveHostSessionTabIdForWebSessionTab.mockReturnValue('host-terminal')
    const runtimeCall = bridge(vi.fn().mockResolvedValue(rpcOk()))

    await activateWebRuntimeSessionTab({
      worktreeId: WORKTREE_ID,
      tabId: 'local-terminal',
      leafId: 'leaf-b',
      expectedCurrentLocalTabId: 'unified-local-terminal'
    })

    expect(runtimeCall).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'session.tabs.activate',
        params: expect.objectContaining({ tabId: 'host-terminal', leafId: 'leaf-b' })
      })
    )
    expect(focusIntent()).toEqual({
      hostTabId: 'host-terminal',
      leafId: 'leaf-b',
      expectedCurrentLocalTabId: 'unified-local-terminal'
    })
  })

  it('supersedes browser focus intent when a terminal is activated next', async () => {
    mocks.resolveHostSessionTabIdForWebSessionTab.mockImplementation(
      (_state, args: { tabId: string }) =>
        args.tabId === 'local-browser-unified' ? HOST_TAB : 'host-terminal'
    )
    bridge(vi.fn().mockResolvedValue(rpcOk()))

    await activateWebRuntimeSessionTab({
      worktreeId: WORKTREE_ID,
      tabId: 'local-browser-unified'
    })
    await activateWebRuntimeSessionTab({ worktreeId: WORKTREE_ID, tabId: 'local-terminal' })

    expect(focusIntent()).toEqual({ hostTabId: 'host-terminal' })
  })

  it('sends lifecycle and explicit user close reasons on the wire', async () => {
    const runtimeCall = bridge(queuedReplies(rpcOk(), snapshotReply(), rpcOk(), snapshotReply()))

    await expect(closeTab(LIFECYCLE)).resolves.toBe('applied')
    await expect(closeTab()).resolves.toBe('applied')

    expect(runtimeCall).toHaveBeenNthCalledWith(
      1,
      sessionRequest('session.tabs.closeLifecycle', {
        worktree: WORKTREE,
        tabId: HOST_TAB,
        reason: 'pty-exit',
        publicationEpoch: 'epoch-1',
        terminal: 'term-1'
      })
    )
    expect(runtimeCall).toHaveBeenNthCalledWith(
      3,
      sessionRequest('session.tabs.close', { worktree: WORKTREE, tabId: HOST_TAB, reason: 'user' })
    )
  })

  it('suppresses lifecycle closes when terminal-incarnation evidence is missing', async () => {
    const runtimeCall = bridge(queuedReplies(snapshotReply()))

    await expect(closeTab({ reason: 'pty-exit' })).resolves.toBe('failed')

    expect(calledMethods(runtimeCall)).toEqual(['session.tabs.list'])
    expectAuthorityRestored()
  })

  // Why this distinction is load-bearing: a close that reports 'unknown-tab' lets the client
  // finish a teardown the host cannot, and reporting it for an ordinary failure would tear down
  // tabs a reachable host still holds.
  // Note: 'selector_not_found' is a transient scan cache miss during worktree discovery, not
  // definitive absence proof, so it classifies as 'failed' and must not drop TTL eviction.
  // #9194: a host can answer tab_not_found and still keep republishing the surface. The close
  // intent is what hides the mirror, so letting it age out handed the user back a phantom pane
  // whose handle is already gone -- and closing it again just restarted the same TTL loop.
  it.each([
    ['tab_not_found', 'unknown-tab', true],
    ['selector_not_found', 'failed', false],
    ['terminal_tab_not_found', 'unknown-tab', true],
    ['runtime_rpc_timeout', 'failed', false]
  ])(
    'classifies a %s close refusal as %s, suppressed past the close-intent TTL: %s',
    async (code, outcome, stillPending) => {
      closeAnswered(rpcError(code))

      await expect(closeTab()).resolves.toBe(outcome)

      const hostTabId = toHostSessionTabId('local-browser-unified')
      expect(isHidden(hostTabId, Date.now() + 60_000)).toBe(stillPending)
    }
  )

  // #9194, slow host: the close RPC can answer `tab_not_found` at any point up to its own timeout,
  // and a host that still republishes the surface keeps querying the intent in the meantime. That
  // query is what evicts an expired entry, so a TTL under the RPC timeout leaves nothing for the
  // durable flip to reach and the pane the user closed comes back.
  it('keeps a tab_not_found close suppressed when the host answers slower than the old TTL', async () => {
    const startedAt = 1_700_000_000_000
    let clock = startedAt
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => clock)
    const hostTabIds = [toHostSessionTabId('local-browser-unified'), HOST_TAB]
    let pendingWhileHostRepublished: boolean[] = []
    try {
      bridge(
        queuedReplies()
          .mockImplementationOnce(() => {
            clock = startedAt + WEB_SESSION_TAB_RPC_TIMEOUT_MS - 1
            pendingWhileHostRepublished = hostTabIds.map((hostTabId) => isHidden(hostTabId, clock))
            return Promise.resolve(rpcError('tab_not_found'))
          })
          .mockResolvedValueOnce(snapshotReply())
      )

      await expect(closeTab()).resolves.toBe('unknown-tab')

      expect(pendingWhileHostRepublished).toEqual([true, true])
      expect(hostTabIds.map((hostTabId) => isHidden(hostTabId, clock + 60_000))).toEqual([
        true,
        true
      ])
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('fails closed when reconnect routes a lifecycle close to an older host', async () => {
    const runtimeCall = closeAnswered(
      rpcError('method_not_found', 'Unknown method: session.tabs.closeLifecycle')
    )

    await expect(closeTab(LIFECYCLE)).resolves.toBe('failed')

    expect(runtimeCall).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ method: 'session.tabs.closeLifecycle' })
    )
    expect(calledMethods(runtimeCall)).not.toContain('session.tabs.close')
    expectAuthorityRestored()
    expect(isHidden()).toBe(false)
  })

  it('restores reconciliation authority when the host refuses a lifecycle close', async () => {
    const authoritative = makeSnapshot()
    authoritative.snapshotVersion = 6
    bridge(
      queuedReplies(
        rpcOk({ closed: true, refused: true, snapshotRepublished: true }),
        rpcOk(authoritative)
      )
    )

    await expect(closeTab(LIFECYCLE)).resolves.toBe('applied')

    expect(isHidden()).toBe(false)
    expectAuthorityRestored()
    expect(mocks.acceptReplayedWebSessionTabsSnapshot.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.applyWebSessionTabsSnapshot.mock.invocationCallOrder[0]!
    )
  })

  it('reports a republished stale-terminal refusal to the caller exactly like a real close', async () => {
    const closeWith = (result: unknown) => {
      closeAnswered(rpcOk(result))
      return closeTab(LIFECYCLE)
    }

    const committed = await closeWith({ closed: true })
    const refused = await closeWith({
      closed: true,
      refused: true,
      refusalReason: 'stale-terminal',
      snapshotRepublished: true
    })

    // Why: this is the whole user-visible bug. The host kept the tab and said so,
    // but the refusal is dropped here — the caller gets the same 'applied' it gets
    // for a real close, so the tab vanishes and silently reappears with no error,
    // no toast and no retry. Any fix must make these two outcomes distinguishable.
    expect(refused).toBe('applied')
    expect(refused).toBe(committed)

    // The un-hide that makes the tab come back.
    expectAuthorityRestored()
    expect(isHidden()).toBe(false)
  })

  it('keeps the close intent when a refused lifecycle close was not republished', async () => {
    closeAnswered(rpcOk({ closed: true, refused: true }))
    recordWebSessionCloseIntent(OWNER, WORKTREE_ID, 'other-host-tab', Date.now())

    await expect(closeTab(LIFECYCLE)).resolves.toBe('applied')

    expect(isHidden()).toBe(true)
    expect(isHidden('other-host-tab')).toBe(true)
    expect(mocks.acceptReplayedWebSessionTabsSnapshot).not.toHaveBeenCalled()
  })

  // STA-6224: clearing on a dropped connection let the host's next snapshot re-add the tab.
  it('holds a user close the host never received and sends it again once reachable', async () => {
    const runtimeCall = bridge(
      vi
        .fn()
        .mockRejectedValueOnce(new Error('socket hang up'))
        .mockResolvedValueOnce(rpcOk({ closed: true }))
        .mockResolvedValue(snapshotReply())
    )

    await expect(closeTab()).resolves.toBe('failed')

    // Durable: a reconnect long after the RPC timeout must still not re-show it.
    expect(isHidden(HOST_TAB, Date.now() + 60_000)).toBe(true)
    const due = takeDueReplays()
    expect(due.map((replay) => replay.hostTabIds[0])).toEqual([HOST_TAB])

    await replayWebSessionTabCloses(ENVIRONMENT_ID, due)

    const closeCalls = runtimeCall.mock.calls.filter(
      ([request]) => request.method === 'session.tabs.close'
    )
    expect(closeCalls).toHaveLength(2)
    expect(closeCalls[1]?.[0]).toMatchObject({ params: { tabId: HOST_TAB, reason: 'user' } })
    expect(takeDueReplays()).toEqual([])
  })

  it.each([
    {
      name: 'holding a close so an idle host still gets the first replay',
      attempt: async (): Promise<unknown> => closeTab()
    },
    {
      name: 'a failed replay so an idle host still gets the next attempt',
      attempt: async (): Promise<unknown> => {
        holdWebSessionCloseForReplay(INTENTS, OWNER, WORKTREE_ID, [HOST_TAB])
        return replayWebSessionTabCloses(ENVIRONMENT_ID, takeDueReplays())
      }
    }
  ])('re-lists the worktree after $name', async ({ attempt }) => {
    vi.useFakeTimers()
    try {
      const runtimeCall = bridge(vi.fn().mockRejectedValue(new Error('socket hang up')))

      await attempt()
      const callsBefore = runtimeCall.mock.calls.length
      await vi.advanceTimersByTimeAsync(5_000)

      expect(calledMethods(runtimeCall).slice(callsBefore)).toContain('session.tabs.list')
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([true, false])('replays pinned consent only to capable hosts (%s)', async (supported) => {
    supportsCapability.mockImplementation(
      async (_environmentId, capability) =>
        supported &&
        (capability === SESSION_TAB_CLOSE_FORCE_RUNTIME_CAPABILITY ||
          capability === SESSION_TAB_CLOSE_REPLAY_REASON_RUNTIME_CAPABILITY)
    )
    const runtimeCall = bridge(
      queuedReplies()
        .mockRejectedValueOnce(new Error('connection dropped before close'))
        .mockResolvedValueOnce(rpcOk({ closed: true }))
        .mockResolvedValueOnce(snapshotReply())
    )
    await closeTab({ force: true })
    await replayWebSessionTabCloses(ENVIRONMENT_ID, takeDueReplays())
    expect(runtimeCall).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        method: 'session.tabs.close',
        params: {
          worktree: toRuntimeWorktreeSelector(WORKTREE_ID),
          tabId: HOST_TAB,
          ...(supported ? { reason: 'replay', force: true } : { reason: 'user' })
        }
      })
    )
  })

  it('never replays a held close to an environment re-paired since', async () => {
    const runtimeCall = bridge(vi.fn())
    replaceRuntimeEnvironmentRevisions([{ id: ENVIRONMENT_ID, createdAt: 0, pairingRevision: 1 }])
    const owner = { environmentId: ENVIRONMENT_ID, pairingRevision: 1 }
    holdWebSessionCloseForReplay(INTENTS, owner, WORKTREE_ID, [HOST_TAB])
    const due = takeDueReplays()
    // Re-paired between the snapshot that made it due and the send.
    replaceRuntimeEnvironmentRevisions([{ id: ENVIRONMENT_ID, createdAt: 0, pairingRevision: 2 }])

    try {
      await replayWebSessionTabCloses(ENVIRONMENT_ID, due)
    } finally {
      replaceRuntimeEnvironmentRevisions([])
    }

    expect(due).toHaveLength(1)
    expect(runtimeCall).not.toHaveBeenCalled()
    expect(INTENTS.getIntents()?.[ENVIRONMENT_ID]).toBeUndefined()
  })

  it('does not hold a lifecycle close the host never received', async () => {
    bridge(vi.fn().mockRejectedValue(new Error('socket hang up')))

    await closeTab({ ...LIFECYCLE, reason: 'cleanup' })

    expect(takeDueReplays()).toEqual([])
  })

  it('shows the tab again when the host keeps an editor with unsaved edits', async () => {
    const runtimeCall = closeAnswered(rpcError('runtime_error', 'editor_tab_has_unsaved_draft'))

    await expect(closeTab()).resolves.toBe('failed')

    expect(isHidden()).toBe(false)
    expectAuthorityRestored()
    expect(calledMethods(runtimeCall)).toEqual(['session.tabs.close', 'session.tabs.list'])
  })

  it('clears an optimistic close intent when pairing CAS rejects the host call', async () => {
    bridge(vi.fn().mockResolvedValue(rpcError('conflict', 'runtime_environment_replaced')))

    await expect(closeTab()).resolves.toBe('failed')

    expect(isHidden()).toBe(false)
  })
})

// Pins which close failures keep the user's close for replay (round-2 S5), so a dropped code is deliberate.
describe('user close: which failures keep the intent', () => {
  useSessionTabStore()

  async function expectCloseHeld(runtimeCall: RuntimeCallMock, held: boolean): Promise<void> {
    runtimeCall.mockResolvedValue(rpcOk({ closed: true }))
    bridge(runtimeCall)
    await expect(closeTab()).resolves.toBe('failed')
    expect(isHidden(HOST_TAB, Date.now() + 60_000)).toBe(held)
    expect(takeDueReplays().map((replay) => replay.hostTabIds[0])).toEqual(held ? [HOST_TAB] : [])
  }

  // #30130 made a host's Disconnect answer calls locally; a tab closed then came back on reconnect.
  it.each([
    ['runtime_manually_disconnected', true],
    ['runtime_unavailable', true],
    ['remote_runtime_unavailable', true],
    ['runtime_timeout', true],
    ['remote_runtime_timeout', true],
    ['invalid_argument', false],
    ['runtime_rpc_queue_overloaded', false],
    ['ssh_user_disconnected', false],
    ['conflict', false]
  ])('holds the close after %s: %s', async (code, held) => {
    await expectCloseHeld(queuedReplies(rpcError(code, 'failed')), held)
  })

  // #30146: the web client mints runtime_manually_disconnected as a bare Error; it must never drop
  // the close.
  it.each(['runtime_manually_disconnected', 'socket hang up'])(
    'keeps the close when the call throws %s',
    async (message) => {
      await expectCloseHeld(queuedReplies().mockRejectedValueOnce(new Error(message)), true)
    }
  )
})
