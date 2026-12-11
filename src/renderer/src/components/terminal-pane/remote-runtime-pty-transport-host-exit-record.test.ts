import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/runtime-types'
import {
  createRemoteRuntimeTransportMocks,
  readyHostSessionInventoryResponse,
  type MultiplexSubscriptionCallbacks
} from './remote-runtime-pty-transport-test-harness'

// These transport fixtures never read abandoned-launch ownership from the app store.
const appStore = vi.hoisted(() => ({
  getState: vi.fn(() => {
    throw new Error('These transport fixtures must not read app-store ownership')
  })
}))

vi.mock('@/store', () => ({ useAppStore: { getState: appStore.getState } }))

afterEach(() => {
  expect(appStore.getState).not.toHaveBeenCalled()
})

let subscriptionCallbacks: MultiplexSubscriptionCallbacks = null
let resolvedPaneHandle = 'terminal-1'

const {
  runtimeCall,
  subscriptionSendBinary,
  latestSubscribePayload,
  emitSnapshot,
  resetRemoteRuntimeTransport
} = createRemoteRuntimeTransportMocks({
  getCallbacks: () => subscriptionCallbacks,
  setCallbacks: (callbacks) => {
    subscriptionCallbacks = callbacks
  },
  getResolvedPaneHandle: () => resolvedPaneHandle,
  setResolvedPaneHandle: (handle) => {
    resolvedPaneHandle = handle
  }
})

const HOST_TAB_PTY_ID = 'remote:hub-env@@terminal-ended'

type ShowParams = { terminal?: string }

function refuseStream(message: string): void {
  const streamId = latestSubscribePayload().streamId
  subscriptionCallbacks?.onResponse({ ok: true, result: { type: 'error', streamId, message } })
}

function answerShow(terminal: Record<string, unknown>): string[] {
  const shown: string[] = []
  const defaultCall = runtimeCall.getMockImplementation()
  runtimeCall.mockImplementation(async (args: { method: string; params?: ShowParams }) => {
    if (args.method === 'terminal.show') {
      shown.push(args.params?.terminal ?? '')
      return { ok: true, result: { terminal: { handle: 'terminal-ended', ...terminal } } }
    }
    if (args.method === 'session.tabs.list') {
      return readyHostSessionInventoryResponse('terminal-ended')
    }
    return defaultCall?.(args)
  })
  return shown
}

const RETIRED_PANE: RuntimeMobileSessionTabsResult = {
  worktree: 'wt-1',
  publicationEpoch: 'epoch-ready',
  snapshotVersion: 2,
  activeGroupId: null,
  activeTabId: null,
  activeTabType: null,
  tabs: [],
  retiredTerminalSurfaces: [
    {
      parentTabId: 'host-tab-1',
      leafId: 'pane:1',
      terminal: 'terminal-ended',
      ptyId: 'pty-1',
      incarnationId: 'before'
    }
  ]
}

function answerRetiredPane(secondInventory?: unknown): void {
  const defaultCall = runtimeCall.getMockImplementation()
  let inventories = 0
  runtimeCall.mockImplementation(async (request: { method: string; params?: unknown }) => {
    if (request.method === 'session.tabs.activate') {
      return { ok: false, error: { code: 'tab_not_found', message: 'tab_not_found' } }
    }
    if (request.method === 'session.tabs.list') {
      return ++inventories > 1 && secondInventory
        ? secondInventory
        : { ok: true, result: RETIRED_PANE }
    }
    if (request.method === 'terminal.show') {
      return {
        ok: true,
        result: {
          terminal: {
            verdict: 'exited',
            ptyId: 'pty-1',
            incarnationId: 'before',
            exitCause: { kind: 'exited', exitCode: 127 }
          }
        }
      }
    }
    return defaultCall?.(request)
  })
}

async function attachRestoredHostTab(onPtyExit: (ptyId: string, exitCode?: number) => void) {
  resolvedPaneHandle = 'terminal-ended'
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  const transport = createRemoteRuntimePtyTransport('hub-env', {
    worktreeId: 'wt-1',
    tabId: 'web-terminal-host-tab-1',
    leafId: 'pane:1',
    onPtyExit
  })
  transport.attach({ existingPtyId: HOST_TAB_PTY_ID, callbacks: {} })
  await vi.waitFor(() => expect(subscriptionSendBinary).toHaveBeenCalled())
  emitSnapshot(latestSubscribePayload().streamId, 'transcript')
  return transport
}

describe('remote runtime pane whose host session already ended (#31539)', () => {
  beforeEach(() => {
    resetRemoteRuntimeTransport()
  })

  it('settles a shell that exited before attach, then follows a published restart', async () => {
    answerRetiredPane()
    const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
    // This harness resets modules between cases, so publish through the transport's current registry.
    const { queueAcceptedWebSessionTerminalSnapshot } =
      await import('@/runtime/web-session-terminal-handle-events')
    const onPtySpawn = vi.fn()
    const onPtyExit = vi.fn()
    const onPtyRebind = vi.fn()
    const transport = createRemoteRuntimePtyTransport('hub-env', {
      worktreeId: 'wt-1',
      tabId: 'web-terminal-host-tab-1',
      leafId: 'pane:1',
      onPtySpawn,
      onPtyExit,
      onPtyRebind
    })
    try {
      await transport.connect({ url: '', cols: 80, rows: 24, callbacks: {} })
      expect(onPtySpawn).toHaveBeenCalledWith(HOST_TAB_PTY_ID)
      expect(onPtyExit).toHaveBeenCalledWith(HOST_TAB_PTY_ID, 127)
      expect(transport.getRecoveryState?.().phase).toBe('ended')
      expect(subscriptionSendBinary).not.toHaveBeenCalled()

      queueAcceptedWebSessionTerminalSnapshot(
        {
          ...RETIRED_PANE,
          snapshotVersion: 3,
          tabs: [
            {
              type: 'terminal',
              parentTabId: 'host-tab-1',
              id: 'host-tab-1::pane:1',
              leafId: 'pane:1',
              title: 'Terminal',
              isActive: true,
              status: 'ready',
              terminal: 'terminal-ended',
              incarnationId: 'after'
            }
          ]
        },
        'hub-env'
      )
      await vi.waitFor(() => expect(subscriptionSendBinary).toHaveBeenCalled())
      emitSnapshot(latestSubscribePayload().streamId, 'restarted shell')
      await vi.waitFor(() => expect(transport.isConnected()).toBe(true))
      expect(onPtyRebind).toHaveBeenCalledWith(HOST_TAB_PTY_ID, HOST_TAB_PTY_ID, 'after')
      expect(onPtyExit).toHaveBeenCalledOnce()
    } finally {
      transport.destroy?.()
    }
  })

  it('does not report an exit when fresh inventory replaces its retirement proof', async () => {
    answerRetiredPane(readyHostSessionInventoryResponse('terminal-restarted'))
    const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
    const onPtyExit = vi.fn()
    const transport = createRemoteRuntimePtyTransport('hub-env', {
      worktreeId: 'wt-1',
      tabId: 'web-terminal-host-tab-1',
      leafId: 'pane:1',
      onPtyExit
    })
    try {
      await transport.connect({ url: '', cols: 80, rows: 24, callbacks: {} })
      expect(onPtyExit).not.toHaveBeenCalled()
      expect(transport.getRecoveryState?.().phase).toBe('recovering')
    } finally {
      transport.destroy?.()
    }
  })

  it('uses the host exit code when a previously attached stream closes before recovery', async () => {
    const onPtyExit = vi.fn()
    const transport = await attachRestoredHostTab(onPtyExit)
    try {
      answerRetiredPane()
      subscriptionCallbacks?.onClose?.()
      await vi.waitFor(() => expect(onPtyExit).toHaveBeenCalledWith(HOST_TAB_PTY_ID, 127))
      expect(transport.getRecoveryState?.().phase).toBe('ended')
    } finally {
      transport.destroy?.()
    }
  })

  it('settles a stale restored pane as exited when the host verdict is exited', async () => {
    const onPtyExit = vi.fn()
    const transport = await attachRestoredHostTab(onPtyExit)
    const shown = answerShow({
      connected: false,
      verdict: 'exited',
      exitCause: { kind: 'exited', exitCode: 3 }
    })

    refuseStream('terminal_handle_stale')

    await vi.waitFor(() => expect(onPtyExit).toHaveBeenCalledWith(HOST_TAB_PTY_ID, 3))
    expect(onPtyExit).toHaveBeenCalledOnce()
    expect(shown).toEqual(['terminal-ended'])
    expect(transport.getRecoveryState?.().phase).toBe('ended')
    expect(transport.getPtyId()).toBeNull()
    transport.destroy?.()
  })

  it('settles on the exit cause a host without verdicts records', async () => {
    const onPtyExit = vi.fn()
    const transport = await attachRestoredHostTab(onPtyExit)
    answerShow({ connected: false, exitCause: { kind: 'operator_close' } })

    refuseStream('no_connected_pty')

    await vi.waitFor(() => expect(onPtyExit).toHaveBeenCalledWith(HOST_TAB_PTY_ID))
    expect(transport.getRecoveryState?.().phase).toBe('ended')
    transport.destroy?.()
  })

  it.each([
    ['an unverifiable verdict', { connected: false, verdict: 'unverifiable' }],
    [
      'a live verdict over a stale exit cause',
      { connected: true, verdict: 'live', exitCause: { kind: 'operator_close' } }
    ],
    [
      'a stop the host never saw land',
      { connected: false, exitCause: { kind: 'unknown', reason: 'stop_unverified' } }
    ],
    ['an older host without exit fields', { connected: false }]
  ])('keeps retrying on %s', async (_label, terminal) => {
    const onPtyExit = vi.fn()
    const transport = await attachRestoredHostTab(onPtyExit)
    const shown = answerShow(terminal)

    refuseStream('terminal_handle_stale')

    await vi.waitFor(() => expect(shown).toEqual(['terminal-ended']))
    await vi.waitFor(() =>
      expect(runtimeCall).toHaveBeenCalledWith(
        expect.objectContaining({ method: 'session.tabs.list' })
      )
    )
    expect(onPtyExit).not.toHaveBeenCalled()
    expect(transport.getRecoveryState?.().phase).not.toBe('ended')
    expect(transport.getPtyId()).toBe(HOST_TAB_PTY_ID)
    transport.destroy?.()
  })

  it.each([
    ['a new handle', { handle: 'terminal-restarted' }],
    [
      'a new incarnation under the same handle',
      { handle: 'terminal-ended', incarnationId: 'inc-2' }
    ],
    ['a new PTY under the same handle', { handle: 'terminal-ended', ptyId: 'pty-2' }]
  ])('keeps a pane the host already replaced with %s', async (_label, replacement) => {
    const onPtyExit = vi.fn()
    const transport = await attachRestoredHostTab(onPtyExit)
    const shown = answerShow({
      connected: false,
      verdict: 'exited',
      ptyId: 'pty-1',
      incarnationId: 'inc-1'
    })
    const answer = runtimeCall.getMockImplementation()
    runtimeCall.mockImplementation(async (args: { method: string; params?: unknown }) =>
      args.method === 'terminal.resolvePane'
        ? {
            ok: true,
            result: {
              terminal: {
                tabId: 'host-tab-1',
                leafId: 'pane:1',
                worktreeId: 'wt-1',
                ptyId: 'pty-1',
                incarnationId: 'inc-1',
                ...replacement
              }
            }
          }
        : answer?.(args)
    )

    refuseStream('terminal_handle_stale')

    await vi.waitFor(() => expect(shown).toEqual(['terminal-ended']))
    // Why: let the probe's pane read answer; a premature retirement lands within these turns.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(onPtyExit).not.toHaveBeenCalled()
    expect(transport.getRecoveryState?.().phase).not.toBe('ended')
    transport.destroy?.()
  })

  it('leaves a stopped pane the host still publishes to be re-created on activation', async () => {
    const onPtyExit = vi.fn()
    const transport = await attachRestoredHostTab(onPtyExit)
    const shown = answerShow({ connected: false, exitCause: { kind: 'operator_close' } })
    const answer = runtimeCall.getMockImplementation()
    runtimeCall.mockImplementation(async (args: { method: string; params?: unknown }) =>
      args.method === 'session.tabs.list'
        ? {
            ok: true,
            result: {
              worktree: 'wt-1',
              publicationEpoch: 'epoch-ready',
              snapshotVersion: 3,
              activeGroupId: null,
              activeTabId: 'host-tab-1::pane:1',
              activeTabType: 'terminal',
              tabs: [
                {
                  type: 'terminal',
                  id: 'host-tab-1::pane:1',
                  parentTabId: 'host-tab-1',
                  leafId: 'pane:1',
                  title: 'Terminal',
                  isActive: true,
                  status: 'pending-handle',
                  terminal: null
                }
              ]
            }
          }
        : answer?.(args)
    )

    refuseStream('terminal_handle_stale')

    await vi.waitFor(() => expect(shown).toEqual(['terminal-ended']))
    // Why: let the probe's inventory read answer; a premature retirement lands within these turns.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(onPtyExit).not.toHaveBeenCalled()
    expect(transport.getRecoveryState?.().phase).not.toBe('ended')
    transport.destroy?.()
  })

  it('settles a pane whose restore attach is refused as stale before it binds', async () => {
    const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
    const onPtyExit = vi.fn()
    const transport = createRemoteRuntimePtyTransport('env-1', {
      worktreeId: 'wt-1',
      tabId: 'tab-1',
      leafId: 'pane:1',
      onPtyExit
    })
    const shown: string[] = []
    let resolves = 0
    runtimeCall.mockImplementation(async (args: { method: string; params?: ShowParams }) => {
      if (args.method === 'terminal.resolvePane') {
        resolves += 1
        return resolves === 1
          ? { ok: false, error: { code: 'runtime_error', message: 'terminal_handle_stale' } }
          : {
              ok: true,
              result: {
                terminal: {
                  handle: 'terminal-ended',
                  tabId: 'tab-1',
                  leafId: 'pane:1',
                  worktreeId: 'wt-1'
                }
              }
            }
      }
      if (args.method === 'terminal.show') {
        shown.push(args.params?.terminal ?? '')
        return { ok: true, result: { terminal: { connected: false, verdict: 'exited' } } }
      }
      return { ok: true, result: {} }
    })

    transport.attach({ existingPtyId: 'remote:env-1@@terminal-ended', callbacks: {} })

    await vi.waitFor(() => expect(onPtyExit).toHaveBeenCalledWith('remote:env-1@@terminal-ended'))
    expect(shown).toEqual(['terminal-ended'])
    expect(transport.getRecoveryState?.().phase).toBe('ended')
    expect(subscriptionSendBinary).not.toHaveBeenCalled()
    transport.destroy?.()
  })
})
