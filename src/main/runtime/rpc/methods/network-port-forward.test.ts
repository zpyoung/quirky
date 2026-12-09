import '../unused-default-rpc-methods.test-fixture'
import { describe, expect, it, vi } from 'vitest'
import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../../shared/workspace-ports-runtime-capabilities'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import {
  BrowserTunnelDestinationBlockedError,
  reserveBrowserTunnelQuirkyListenerPort
} from '../../../browser/browser-network-tunnel-destination-policy'
import { RpcDispatcher } from '../dispatcher'
import {
  connectPairedPortForwardTarget,
  createNetworkPortForwardMethods
} from './network-port-forward'

function runtime(): QuirkyRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only these accessors; QuirkyRuntimeService is a class, so a structural double cannot satisfy it without the cast.
  return {
    getRuntimeId: () => 'runtime-a',
    registerSubscriptionCleanup: () => {}
  } as unknown as QuirkyRuntimeService
}

const request = {
  id: 'port-forward',
  authToken: 'bound-by-websocket',
  method: 'network.portForward',
  params: {}
}

describe('network.portForward', () => {
  it('dials only the host’s own loopback, whatever the client names', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard only passes the returned socket through; this test never uses it.
    const connect = vi.fn(() => ({}) as never)
    for (const host of [
      '10.0.0.5',
      '169.254.169.254',
      'metadata.google.internal',
      'app.localhost',
      'localhost.example.com',
      '127.0.0.1.nip.io',
      '127.0.0.2',
      '0.0.0.0',
      '::',
      '2130706433'
    ]) {
      expect(() => connectPairedPortForwardTarget({ host, port: 5173 }, connect)).toThrow(
        'port_forward_destination_not_loopback'
      )
    }
    expect(connect).not.toHaveBeenCalled()

    for (const [host, dialed] of [
      ['localhost', 'localhost'],
      ['LOCALHOST', 'localhost'],
      ['127.0.0.1', '127.0.0.1'],
      ['::1', '::1'],
      ['[::1]', '::1']
    ] as const) {
      connectPairedPortForwardTarget({ host, port: 5173 }, connect)
      expect(connect).toHaveBeenLastCalledWith({ host: dialed, port: 5173 })
    }
  })

  it("never reaches the host's own Quirky listeners, even with the browser-tunnel escape hatch set", () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubEnv('QUIRKY_BROWSER_TUNNEL_ALLOW_ALL_DESTINATIONS', '1')
    const release = reserveBrowserTunnelQuirkyListenerPort(6768)
    try {
      expect(() => connectPairedPortForwardTarget({ host: '127.0.0.1', port: 6768 })).toThrow(
        BrowserTunnelDestinationBlockedError
      )
    } finally {
      release()
      vi.unstubAllEnvs()
    }
  })

  it('refuses phones, local callers and clients that did not negotiate forwarding', async () => {
    const dispatcher = new RpcDispatcher({
      runtime: runtime(),
      methods: createNetworkPortForwardMethods()
    })
    const desktop = {
      connectionId: 'connection-a',
      clientKind: 'runtime' as const,
      pairedDeviceId: 'device-a',
      clientCapabilities: [NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY],
      sendBinary: vi.fn(() => true)
    }
    for (const [context, error] of [
      [{ ...desktop, clientKind: 'mobile' as const }, 'authenticated_binary_port_forward_required'],
      [{ ...desktop, pairedDeviceId: undefined }, 'authenticated_binary_port_forward_required'],
      [{ ...desktop, clientCapabilities: [] }, 'port_forward_capability_required']
    ] as const) {
      const registerBinaryMessageHandler = vi.fn()
      const replies: string[] = []
      await dispatcher.dispatchStreaming(request, (reply) => replies.push(reply), {
        ...context,
        registerBinaryMessageHandler
      })
      expect(JSON.parse(replies[0]!).error.message).toBe(error)
      expect(registerBinaryMessageHandler).not.toHaveBeenCalled()
    }
  })
})
