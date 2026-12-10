import type { ClientChannel } from 'ssh2'
import {
  BrowserNetworkTunnelStreamFrameDecoder,
  BrowserNetworkTunnelStreamFrameWriter
} from '../../shared/browser-network-tunnel-stream-framing'
import { BrowserNetworkDeferredSocket } from './browser-network-deferred-socket'
import { BrowserNetworkTunnelClient } from './browser-network-tunnel-client'
import type { BrowserNetworkTunnelDialer } from './browser-network-tunnel-proxy-connect'
import { openExecutionRouteSocketAsDuplex } from './execution-route-socket-duplex'
import {
  SSH_BROWSER_NETWORK_RELAY_FLOW_CONTROL,
  SSH_BROWSER_NETWORK_RELAY_WRITER_LIMITS
} from './ssh-browser-network-relay-protocol'

export function attachSshBrowserNetworkRelay(
  channel: ClientChannel,
  invalidateRoute: () => void
): { dialer: BrowserNetworkTunnelDialer; isValid: () => boolean; close: () => void } {
  let closed = false
  const close = (error = new Error('browser_tunnel_execution_host_unavailable')): void => {
    if (closed) {
      return
    }
    closed = true
    decoder.close()
    writer.close()
    client.close(error)
    channel.close()
    invalidateRoute()
  }
  const writer = new BrowserNetworkTunnelStreamFrameWriter(
    (bytes, callback) => channel.stdin.write(bytes, callback),
    close,
    SSH_BROWSER_NETWORK_RELAY_WRITER_LIMITS
  )
  const decoder = new BrowserNetworkTunnelStreamFrameDecoder((frame) => {
    client.handleBinary(frame)
  }, close)
  const client = new BrowserNetworkTunnelClient({
    tunnelGeneration: 1,
    flowControl: SSH_BROWSER_NETWORK_RELAY_FLOW_CONTROL,
    sendBinary: (frame) => writer.send(frame),
    onClosed: close
  })
  channel.on('error', close)
  channel.stdin.on('error', close)
  channel.stderr.on('error', close)
  channel.once('exit', () => close())
  channel.once('close', () => close())
  channel.on('data', (bytes: Buffer) => decoder.feed(bytes))
  channel.resume()

  const connect: BrowserNetworkTunnelDialer['connect'] = (target) => {
    const socket = new BrowserNetworkDeferredSocket()
    void client.open(target).then(
      (source) => socket.attach(source),
      (error: unknown) => socket.fail(error instanceof Error ? error : new Error(String(error)))
    )
    return socket
  }
  return {
    isValid: () => !closed && !channel.destroyed && !client.streamIdsExhausted,
    close,
    dialer: {
      connect,
      openTransport: async (target, signal) => {
        signal.throwIfAborted()
        const socket = connect(target)
        const abandon = (): void => {
          socket.destroy()
        }
        signal.addEventListener('abort', abandon, { once: true })
        try {
          return await openExecutionRouteSocketAsDuplex(socket)
        } finally {
          signal.removeEventListener('abort', abandon)
        }
      }
    }
  }
}
