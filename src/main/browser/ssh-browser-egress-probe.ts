import type { Client } from 'ssh2'
import { probeTcpForwarding, type TcpForwardingVerdict } from '../ssh/ssh-tcp-forwarding-probe'
import { lastChannelOpenFailure } from '../ssh/port-forwarding/system-ssh-port-forward-provider'
import type { SystemSshDynamicForwardProcess } from '../ssh/system-transport/system-ssh-dynamic-forward-process'
import { openConnectedSocket } from './browser-network-execution-route'
import { SystemSshSocksClientSocket } from './system-ssh-socks-client-socket'

// A literal outside sshd's loopback allowlist, without querying DNS or an external service.
const EGRESS_TARGET = { host: '0.0.0.0', port: 9 } as const
const PROBE_TIMEOUT_MS = 4_000

export function probeSsh2BrowserEgress(
  client: Client,
  signal: AbortSignal
): Promise<TcpForwardingVerdict> {
  return probeTcpForwarding({ getClient: () => client }, EGRESS_TARGET.port, PROBE_TIMEOUT_MS, {
    host: EGRESS_TARGET.host,
    signal
  })
}

export function probeSystemSshBrowserEgress(
  forward: SystemSshDynamicForwardProcess,
  signal: AbortSignal
): Promise<TcpForwardingVerdict> {
  if (signal.aborted) {
    return Promise.resolve('unverifiable')
  }
  return new Promise((resolve) => {
    let settled = false
    let grace: ReturnType<typeof setTimeout> | undefined
    const socket = new SystemSshSocksClientSocket(EGRESS_TARGET, (dialSignal) =>
      openConnectedSocket({ host: '127.0.0.1', port: forward.localPort }, dialSignal)
    )
    const settle = (verdict: TcpForwardingVerdict): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      clearTimeout(grace)
      signal.removeEventListener('abort', onAbort)
      forward.process.stderr?.off('data', onLog)
      socket.destroy()
      resolve(verdict)
    }
    const onAbort = (): void => settle('unverifiable')
    const onLog = (): void => {
      // No other dynamic-channel opens run before this probe completes.
      const reason = lastChannelOpenFailure(forward.stderrTail())
      if (reason) {
        settle(reason === 'administratively-prohibited' ? 'refused' : 'allowed')
      }
    }
    const onDropped = (): void => {
      onLog()
      if (!settled) {
        // ssh can drop the SOCKS socket before its stderr chunk is delivered.
        grace ??= setTimeout(onAbort, 500)
      }
    }
    const timer = setTimeout(onAbort, PROBE_TIMEOUT_MS)
    signal.addEventListener('abort', onAbort, { once: true })
    forward.process.stderr?.on('data', onLog)
    socket.on('connect', () => settle('allowed'))
    socket.on('end', onDropped)
    socket.on('error', onDropped)
    socket.on('close', onDropped)
  })
}
