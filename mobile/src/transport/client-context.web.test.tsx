import type { ReactElement } from 'react'
import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import { BRIDGE_PROTOCOL_VERSION } from '../mobile-web-shell/bridge/bridge-envelope'
import { BRIDGE_PAGE_CLIENT_ID } from '../mobile-web-shell/bridge/bridge-page-client-identity'
import type { BridgeRpcClient } from '../mobile-web-shell/bridge/bridge-rpc-client'
import type { RpcClientContextValue } from './rpc-client-context-contract'

// The web file re-exports the screen hooks, and reaching the real ones imports the Expo runtime
// this test does not have. Nothing below calls one.
vi.mock('./host-client-hooks', () => ({
  useDisconnectHostClient: () => () => {},
  useForceReconnect: () => null,
  useForgetHostClient: () => () => {},
  useHostClient: () => ({ client: null, clientId: null, state: 'disconnected' }),
  usePrimeHosts: () => () => {},
  useRefreshHostClient: () => () => {}
}))

import { RpcClientProvider, useRpcClientContext } from './client-context.web'
import { openShellPage, shellInit } from './page-shell-channel.test-fixture'

const INIT = shellInit('connected', 2)

/** What the page mounted, and what it holds — the two things the provider decides. */
const screen: { mounts: number; context: RpcClientContextValue | null } = {
  mounts: 0,
  context: null
}

function Screen(): null {
  screen.context = useRpcClientContext()
  screen.mounts += 1
  return null
}

function render(client: BridgeRpcClient): ReactElement {
  return (
    <RpcClientProvider client={client}>
      <Screen />
    </RpcClientProvider>
  )
}

function readContext(): RpcClientContextValue {
  const context = screen.context
  if (context === null) {
    throw new Error('no screen mounted')
  }
  return context
}

/** The provider mounted over a page whose shell has already opened a session. */
function mountPage() {
  const page = openShellPage(INIT)
  mountTree(render(page.client))
  return page
}

function reconnecting(deliver: (frame: unknown) => void): void {
  act(() => {
    deliver({
      v: BRIDGE_PROTOCOL_VERSION,
      type: 'state',
      connection: { ...INIT.connection, state: 'reconnecting' }
    })
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  screen.mounts = 0
  screen.context = null
})

afterEach(() => {
  vi.useRealTimers()
  Reflect.deleteProperty(globalThis, 'quirkyBridge')
})

describe('the page provider', () => {
  it('answers every screen with the one client the page has', () => {
    const { client } = mountPage()

    expect(screen.mounts).toBe(1)
    const context = readContext()
    expect(context.acquire('host-a', {})).toBe(client)
    // No host is named anywhere in the protocol, so a second route's host gets the same client.
    expect(context.acquire('host-b', {})).toBe(client)
    expect(context.getAllClients()).toEqual([
      { hostId: 'host-a', client },
      { hostId: 'host-b', client }
    ])
  })

  it('reads the connection the shell primed rather than a state of its own', () => {
    mountPage()

    const context = readContext()
    expect(context.getState('host-a')).toBe('connected')
    expect(context.getKnownState('host-a')).toBe('connected')
    expect(context.getReconnectAttempt('host-a')).toBe(2)
    expect(context.getLastConnectedAt('host-a')).toBe(1700)
  })

  it('claims the placeholder the shell swaps, never the session id', () => {
    mountPage()

    // `terminal.subscribe` carries this as `client.id`; null would leave the terminal unfed.
    expect(readContext().getClientId('host-a')).toBe(BRIDGE_PAGE_CLIENT_ID)
    expect(readContext().getClientId('host-a')).not.toBe(INIT.sessionId)
  })

  it('keeps the same identity across a remount, so a resent message keeps its caller', () => {
    const { client, deliver } = mountPage()
    const first = readContext().getClientId('host-a')

    // A shell remount mints a new session id; a per-document identity would follow it and make the
    // composer's send journal refuse "send it again" for good.
    act(() => {
      deliver({ ...INIT, sessionId: 'session-b' })
      mountTree(render(client))
    })

    expect(readContext().getClientId('host-a')).toBe(first)
    expect(first).toBe(BRIDGE_PAGE_CLIENT_ID)
  })

  it('carries a state change from the shell to the screens watching it', () => {
    const { deliver } = mountPage()
    const listener = vi.fn()
    readContext().subscribeHostState('host-a', listener)

    reconnecting(deliver)

    expect(listener).toHaveBeenCalledWith('reconnecting')
    expect(readContext().getState('host-a')).toBe('reconnecting')
  })

  it('wakes a screen watching every host on the same change', () => {
    const { deliver } = mountPage()
    const listener = vi.fn()
    readContext().subscribeAllHosts(listener)

    reconnecting(deliver)

    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('stops listening when the screen that asked goes away', () => {
    const { deliver } = mountPage()
    const listener = vi.fn()
    const unsubscribe = readContext().subscribeHostState('host-a', listener)
    unsubscribe()

    reconnecting(deliver)

    expect(listener).not.toHaveBeenCalled()
  })

  it('never closes, drops or re-dials the connection the shell owns', () => {
    const { client } = openShellPage(INIT)
    const close = vi.spyOn(client, 'close')
    mountTree(render(client))

    const context = readContext()
    context.release('host-a', {})
    context.releaseAndCloseIfUnused('host-a', {})
    context.closeIfUnused('host-a')
    context.disconnectHostClient('host-a')
    context.forgetHostClient('host-a')
    context.refreshHostClient('host-a')

    expect(close).not.toHaveBeenCalled()
    expect(context.acquire('host-a', {})).toBe(client)
  })

  it('offers no re-dial at all, so no screen can wire a Retry to one', () => {
    // Null and not an inert function: every Retry reads it to decide whether it renders.
    mountPage()
    expect(readContext().forceReconnect).toBeNull()
  })
})
