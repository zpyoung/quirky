import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc-client'
import type {
  ForceReconnect,
  RpcClientContextValue
} from '../transport/rpc-client-context-contract'

// The panel inside the shell's page: `client-context` and `route-handoff` resolve to their `.web`
// siblings, as the page bundle does.

const doubles = vi.hoisted(
  (): {
    read: () => RpcClientContextValue | null
    nativeRedial: ForceReconnect | undefined
    connection: { client: RpcClient | null; state: string }
  } => ({
    read: () => null,
    nativeRedial: undefined,
    connection: { client: null, state: 'reconnecting' }
  })
)

const router = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  dismissTo: vi.fn(),
  back: vi.fn(),
  canGoBack: vi.fn(() => false)
}))

vi.mock('expo-router', () => ({ useRouter: () => router, usePathname: () => '/' }))
vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    Platform: { OS: 'web', select: (choices: Record<string, unknown>) => choices.web }
  })
)
vi.mock('../components/MobileAgentIcon', () => ({ MobileAgentIcon: () => null }))
vi.mock('../components/BottomDrawer', () => ({ BottomDrawer: () => null }))
vi.mock('../platform/clipboard', () => ({ useClipboardWriter: () => ({ writeText: vi.fn() }) }))
vi.mock('../navigation/route-handoff', async () => await import('../navigation/route-handoff.web'))
vi.mock('../transport/client-context', async () => await import('../transport/client-context.web'))
// Forwards to the provider this suite mounts: an awaited mock of the real sibling deadlocks.
vi.mock('../transport/host-client-hooks', () => ({
  useDisconnectHostClient: () => () => {},
  useForceReconnect: () =>
    doubles.nativeRedial === undefined ? doubles.read()?.forceReconnect : doubles.nativeRedial,
  useForgetHostClient: () => () => {},
  useHostClient: () => ({ ...doubles.connection, clientId: null }),
  usePrimeHosts: () => () => {},
  useRefreshHostClient: () => () => {}
}))

import {
  BRIDGE_NAVIGATE_BACK_NOTIFY,
  BRIDGE_PROTOCOL_VERSION
} from '../mobile-web-shell/bridge/bridge-envelope'
import { createFakeBridgePortPair } from '../mobile-web-shell/bridge/bridge-port-pair-test-harness'
import { createFakeRpcClient } from '../mobile-web-shell/bridge-host-test-fakes'
import { mountTreeAsync } from '../test-support/mounted-react'
import { RpcClientProvider, useRpcClientContext } from '../transport/client-context.web'
import { MobileAgentSessionHistoryPanel } from './MobileAgentSessionHistoryPanel'

doubles.read = useRpcClientContext

type Pair = ReturnType<typeof createFakeBridgePortPair>

beforeEach(() => {
  doubles.nativeRedial = undefined
  doubles.connection = { client: null, state: 'reconnecting' }
  router.back.mockClear()
  router.canGoBack.mockReturnValue(false)
})

function panel(pair: Pair) {
  return (
    <RpcClientProvider client={pair.client}>
      <MobileAgentSessionHistoryPanel hostId="host-a" worktreeId="wt-1" name="my worktree" />
    </RpcClientProvider>
  )
}

async function mountPanel(pair: Pair = createFakeBridgePortPair()): Promise<ReactTestRenderer> {
  await pair.flush()
  return mountTreeAsync(panel(pair))
}

function pressBack(tree: ReactTestRenderer): void {
  const back = tree.root
    .findAll((node) => node.props.accessibilityLabel === 'Back')
    .filter((node) => typeof node.props.onPress === 'function')
  expect(back).toHaveLength(1)
  act(() => {
    back[0]?.props.onPress()
  })
}

function notifications(pair: Pair): { type?: string; name?: string }[] {
  return pair.toShell.map((json) => JSON.parse(json)).filter((frame) => frame.type === 'notify')
}

describe("the agent-history panel's Back button inside the shell's page", () => {
  // The page has a single history entry, so expo-router's own `back()` would go nowhere.
  it('hands the pop to the shell, because this document has nowhere to go back to', async () => {
    const pair = createFakeBridgePortPair()
    const tree = await mountPanel(pair)
    expect(pair.client.getShellSession()).not.toBeNull()
    expect(notifications(pair)).toEqual([])
    pressBack(tree)
    await pair.flush()

    expect(notifications(pair)).toEqual([
      { v: BRIDGE_PROTOCOL_VERSION, type: 'notify', name: BRIDGE_NAVIGATE_BACK_NOTIFY }
    ])
    expect(router.back).not.toHaveBeenCalled()
  })

  it('pops this document when the page itself grew a stack', async () => {
    router.canGoBack.mockReturnValue(true)
    const pair = createFakeBridgePortPair()
    pressBack(await mountPanel(pair))
    await pair.flush()

    expect(notifications(pair).map((frame) => frame.name)).not.toContain(
      BRIDGE_NAVIGATE_BACK_NOTIFY
    )
    expect(router.back).toHaveBeenCalled()
  })
})

function retryControls(rendered: ReactTestRenderer): ReactTestInstance[] {
  return rendered.root
    .findAll((node) => String(node.type) === 'Pressable')
    .filter((node) =>
      node
        .findAll((text) => String(text.type) === 'Text')
        .some((text) => text.props.children === 'Retry')
    )
}

describe("the agent-history panel's Retry while the host is unreachable", () => {
  it('is absent on the page, where nothing can re-dial', async () => {
    const rendered = await mountPanel()
    expect(
      rendered.root.findAll((node) => node.props.children === 'Waiting for host…')
    ).not.toHaveLength(0)
    expect(retryControls(rendered)).toHaveLength(0)
  })

  it('still renders natively and re-dials this host', async () => {
    const redial = vi.fn(() => Promise.resolve())
    doubles.nativeRedial = redial
    const [retry] = retryControls(await mountPanel())
    act(() => {
      retry?.props.onPress()
    })
    expect(redial.mock.calls).toEqual([['host-a']])
  })

  // Nothing on the page re-dials, so the load has to re-run when the shell's own reconnect lands.
  it('loads again when the shell reconnects, which is what the missing Retry relies on', async () => {
    const pair = createFakeBridgePortPair()
    const rendered = await mountPanel(pair)
    expect(retryControls(rendered)).toHaveLength(0)
    const client = createFakeRpcClient()
    doubles.connection = { client, state: 'connected' }
    await act(async () => {
      rendered.update(panel(pair))
    })
    expect(client.requests.map((request) => request.method)).toContain('status.get')
  })
})
