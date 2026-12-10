import { connect } from 'node:net'
import {
  BrowserNetworkTunnelStreamFrameDecoder,
  BrowserNetworkTunnelStreamFrameWriter
} from '../../shared/browser-network-tunnel-stream-framing'
import { BrowserNetworkTunnelSession } from './browser-network-tunnel-session'
import {
  SSH_BROWSER_NETWORK_RELAY_FLOW_CONTROL,
  SSH_BROWSER_NETWORK_RELAY_READY,
  SSH_BROWSER_NETWORK_RELAY_WRITER_LIMITS
} from './ssh-browser-network-relay-protocol'

function shutdown(error?: Error): void {
  if (closed) {
    return
  }
  closed = true
  decoder.close()
  writer.close()
  session.close()
  process.stdin.destroy()
  process.stdout.end()
  process.exitCode = error ? 1 : 0
}

let closed = false
const writer = new BrowserNetworkTunnelStreamFrameWriter(
  (bytes, callback) => process.stdout.write(bytes, callback),
  shutdown,
  SSH_BROWSER_NETWORK_RELAY_WRITER_LIMITS
)
const session = new BrowserNetworkTunnelSession({
  tunnelGeneration: 1,
  flowControl: SSH_BROWSER_NETWORK_RELAY_FLOW_CONTROL,
  connect: (target) => connect({ ...target, allowHalfOpen: true }),
  sendBinary: (frame) => writer.send(frame),
  onClose: shutdown
})
const decoder = new BrowserNetworkTunnelStreamFrameDecoder((frame) => {
  session.handleBinary(frame)
}, shutdown)
process.stdin.on('data', (bytes: Buffer) => decoder.feed(bytes))
process.stdin.on('end', () => shutdown())
process.stdin.on('error', shutdown)
process.stdout.on('error', shutdown)
process.once('SIGTERM', () => shutdown())
process.once('SIGINT', () => shutdown())
process.stdout.write(SSH_BROWSER_NETWORK_RELAY_READY)
