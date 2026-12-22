import { createElement, useEffect } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountTreeAsync } from '../test-support/mounted-react'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcClient } from '../transport/rpc-client'
import { HostProtocolGate } from './HostProtocolGate'
import { useHostProtocolGates } from './host-protocol-gates-context'

const nativeTestState = vi.hoisted(() => ({
  openUrl: vi.fn(),
  platform: { OS: 'ios' as 'ios' | 'android' }
}))

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    Linking: { openURL: nativeTestState.openUrl },
    Platform: nativeTestState.platform
  })
)

vi.mock('expo-router', () => ({
  router: { replace: vi.fn() },
  // `ProtocolBlockScreen` reaches the router through the navigation handoff now, and the handoff's
  // native form is this hook. Its web form is what posts the target to the shell.
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), back: vi.fn(), dismissTo: vi.fn() })
}))

// Why: mock only client acquisition; the gate must exercise the real
// useHostStatusGates → evaluateCompat → ProtocolBlockScreen wiring.
const hostClient = vi.hoisted(() => ({
  current: { client: null as RpcClient | null, state: 'disconnected' as string }
}))
vi.mock('../transport/host-client-hooks', () => ({
  useHostClient: () => hostClient.current
}))
// The wall's release offer: the native hook imports the update checker module.
vi.mock('../app-update/use-wall-app-update', () => ({ useWallAppUpdate: () => null }))
// Descriptor bookkeeping only; the real recorder reaches the native keychain through host-store.
vi.mock('../transport/host-descriptor-recorder', () => ({
  recordHostDescriptorFromStatus: vi.fn()
}))

const clientWithStatus = (result: Record<string, unknown>) => rpcTestClient(() => rpcOk(result))

const silentClient = () => rpcTestClient(() => new Promise<never>(() => {}))

const MOBILE_TOO_OLD = { protocolVersion: 5, minCompatibleMobileVersion: 999 }
const COMPATIBLE = { protocolVersion: 5, minCompatibleMobileVersion: 0 }

function connect(client: RpcClient | null, state = 'connected'): void {
  hostClient.current = { client, state }
}

function GateConsumer() {
  const { hostCapabilities } = useHostProtocolGates()
  return createElement('GateStatus', null, hostCapabilities.join(','))
}

// Counts mounts so a test can prove the routes were never torn down, which presence alone can't.
const probeMounts = { count: 0 }
function MountProbe() {
  useEffect(() => {
    probeMounts.count += 1
  }, [])
  return createElement('MountProbe')
}

function gateElement() {
  const children = createElement(
    'HostContent',
    null,
    createElement(GateConsumer),
    createElement(MountProbe)
  )
  const props = { hostId: 'host-1', children }
  return createElement(HostProtocolGate, props)
}

const renderGate = () => mountTreeAsync(gateElement())

/** Changes what the host client hook answers and re-renders the mounted gate. */
async function reconnect(
  renderer: ReactTestRenderer,
  client: RpcClient,
  state = 'connected'
): Promise<void> {
  await act(async () => {
    connect(client, state)
    renderer.update(gateElement())
    await Promise.resolve()
  })
}

function renderedText(renderer: ReactTestRenderer): string {
  return JSON.stringify(renderer.toJSON())
}

async function gateText(client: RpcClient | null, state = 'connected'): Promise<string> {
  connect(client, state)
  return renderedText(await renderGate())
}

const ofType = (renderer: ReactTestRenderer, type: string) =>
  renderer.root.findAll((node) => String(node.type) === type)

describe('HostProtocolGate', () => {
  beforeEach(() => {
    nativeTestState.openUrl.mockClear()
    nativeTestState.platform.OS = 'ios'
    probeMounts.count = 0
    // A blocked verdict warns; keep test output clean without hiding errors.
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('replaces the host UI with the block screen when mobile is too old', async () => {
    const output = await gateText(clientWithStatus(MOBILE_TOO_OLD))
    expect(output).toContain('Update Quirky Mobile')
    expect(output).not.toContain('Open App Store')
    expect(output).not.toContain('HostContent')
  })

  it('routes Android mobile updates to GitHub Releases', async () => {
    nativeTestState.platform.OS = 'android'
    connect(clientWithStatus(MOBILE_TOO_OLD))
    const renderer = await renderGate()
    const output = renderedText(renderer)
    expect(output).toContain('Update Quirky Mobile')
    expect(output).toContain('Update Quirky Mobile from GitHub Releases')
    expect(output).toContain('Open GitHub Releases')
    expect(output).not.toContain('mobile app store')
    expect(output).not.toContain('HostContent')
    act(() => ofType(renderer, 'Pressable')[0]?.props.onPress())
    expect(nativeTestState.openUrl).toHaveBeenCalledWith(
      'https://github.com/zpyoung/quirky/releases'
    )
  })

  it('replaces the host UI with the block screen when desktop is too old', async () => {
    const output = await gateText(
      clientWithStatus({ protocolVersion: 0, minCompatibleMobileVersion: 0 })
    )
    expect(output).toContain('Update Quirky on your computer')
    expect(output).toContain('Open GitHub Releases')
    expect(output).not.toContain('HostContent')
  })

  it('renders the host UI when the verdict is ok', async () => {
    const client = clientWithStatus({ ...COMPATIBLE, capabilities: ['browser.screencast.v1'] })
    const output = await gateText(client)
    expect(output).toContain('HostContent')
    expect(output).toContain('browser.screencast.v1')
    expect(output).not.toContain('Update Quirky')
    expect(client.sendRequest).toHaveBeenCalledOnce()
  })

  it('renders the host UI while the host connection is still pending', async () => {
    expect(await gateText(null, 'connecting')).toContain('HostContent')
  })

  it('does not mount host routes before a connected host passes the compatibility probe', async () => {
    const client = silentClient()
    const output = await gateText(client)
    expect(output).toContain('Checking host compatibility')
    expect(output).not.toContain('HostContent')
    expect(probeMounts.count).toBe(0)
    expect(client.sendRequest).toHaveBeenCalledOnce()
  })

  it('overlays the pending spinner instead of unmounting routes mounted while connecting', async () => {
    connect(null, 'connecting')
    const renderer = await renderGate()
    expect(renderedText(renderer)).toContain('HostContent')
    expect(probeMounts.count).toBe(1)

    await reconnect(renderer, silentClient())

    const output = renderedText(renderer)
    expect(output).toContain('HostContent')
    expect(output).toContain('Checking host compatibility')
    // The cold-start remount this replaces destroys in-flight deep navigation.
    expect(probeMounts.count).toBe(1)
    const overlay = ofType(renderer, 'View').find(
      (node) => node.props.accessibilityViewIsModal === true
    )
    expect(overlay?.props.pointerEvents).toBe('auto')
  })

  it('still replaces mounted routes when the verdict comes back blocked', async () => {
    connect(null, 'connecting')
    const renderer = await renderGate()
    expect(renderedText(renderer)).toContain('HostContent')

    await reconnect(renderer, clientWithStatus(MOBILE_TOO_OLD))

    const output = renderedText(renderer)
    expect(output).toContain('Update Quirky Mobile')
    expect(output).not.toContain('HostContent')
  })

  it('keeps an already-validated host route mounted while reconnect status is pending', async () => {
    const replies = [rpcOk(COMPATIBLE)]
    const client = rpcTestClient(() => replies.shift() ?? new Promise<never>(() => {}))
    connect(client)
    const renderer = await renderGate()

    await reconnect(renderer, client, 'disconnected')
    await reconnect(renderer, client)

    const output = renderedText(renderer)
    expect(output).toContain('HostContent')
    // The host already answered once, so a reconnect probe must not dim the UI it validated.
    expect(output).not.toContain('Checking host compatibility')
    expect(client.sendRequest).toHaveBeenCalledTimes(2)
  })

  it('fails open when a connected host cannot answer the status probe', async () => {
    expect(await gateText(rpcTestClient(() => rpcFail('unavailable')))).toContain('HostContent')
  })
})
