import { BRIDGE_PROTOCOL_VERSION } from '../mobile-web-shell/bridge/bridge-envelope'
import type { BridgeRpcClient } from '../mobile-web-shell/bridge/bridge-rpc-client'
import { createShellPageClient } from '../mobile-web-shell/bridge/page-bootstrap'

export function shellInit(state: string, reconnectAttempt: number) {
  return {
    v: BRIDGE_PROTOCOL_VERSION,
    type: 'init',
    sessionId: 'session-a',
    buildId: 'build-a',
    connection: {
      state,
      reconnectAttempt,
      lastConnectedAt: 1700,
      lastInboundAt: 1800,
      generation: 5
    },
    grants: { rpc: { maxPendingRequests: 64, maxSubscriptions: 32 }, native: [] }
  }
}

/**
 * Installs the channel the shell's document-start script would, and returns the page's one client
 * already holding the session `init` opened. The suite deletes `quirkyBridge` afterwards.
 */
export function openShellPage(init: ReturnType<typeof shellInit>): {
  client: BridgeRpcClient
  deliver: (frame: unknown) => void
} {
  const channel: {
    postMessage: (json: string) => void
    onmessage: ((e: { data: string }) => void) | null
  } = { postMessage: () => {}, onmessage: null }
  Object.defineProperty(globalThis, 'quirkyBridge', { value: channel, configurable: true })
  const client = createShellPageClient()
  if (client === null) {
    throw new Error('no channel installed')
  }
  const deliver = (frame: unknown) => {
    channel.onmessage?.({ data: JSON.stringify(frame) })
  }
  deliver(init)
  return { client, deliver }
}
