import type { LookupAddress, LookupOptions } from 'node:dns'
import { connect, type Socket } from 'node:net'
import { BrowserNetworkExecutionHost } from '../../shared/browser-network-execution-host'
import type { BrowserNetworkTunnelOpen } from '../../shared/browser-network-tunnel-protocol'
import type { BrowserNetworkTunnelSocket } from './browser-network-tunnel-stream-state'
import { readNetworkProxySettings } from './browser-network-proxy-settings-source'
import { selectBrowserNetworkTunnelProxy } from './browser-network-tunnel-proxy-selection'
import {
  auditBrowserTunnelDestinationBlocked,
  browserTunnelRemoteTargetBlockReason,
  browserTunnelTargetBlockReason,
  BrowserTunnelDestinationBlockedError,
  createBrowserTunnelGuardedLookup,
  isBrowserTunnelPolicyDisabled
} from './browser-network-tunnel-destination-policy'
import {
  connectThroughBrowserNetworkTunnelProxy,
  type BrowserNetworkTunnelDialer
} from './browser-network-tunnel-proxy-connect'

export type BrowserNetworkExecutionRoute = {
  key: string
  forwardingBlocked?: boolean
  connect: (target: BrowserNetworkTunnelOpen) => BrowserNetworkTunnelSocket
  whenInvalidated?: Promise<void>
  isValid: () => boolean
  close: () => void | Promise<void>
}

export type BrowserNetworkExecutionRouteContext = {
  executionHost: BrowserNetworkExecutionHost
  runtimeId: string
  runtimeRevision: number
  signal?: AbortSignal
}

export type BrowserNetworkExecutionRouteResolver = (
  context: BrowserNetworkExecutionRouteContext
) => Promise<BrowserNetworkExecutionRoute>

export function browserNetworkExecutionHostKey(host: BrowserNetworkExecutionHost): string {
  if (host.kind === 'native') {
    return JSON.stringify(['native', host.runtimeId, host.revision])
  }
  const ssh = requireSshExecutionHost(host)
  return JSON.stringify(['ssh', ssh.targetId, ssh.providerEpoch, ssh.connectionGeneration])
}

/** Narrows a non-native host; the wire type still admits kinds this build cannot route. */
export function requireSshExecutionHost(
  host: BrowserNetworkExecutionHost
): Extract<BrowserNetworkExecutionHost, { kind: 'ssh' }> {
  if (host.kind !== 'ssh') {
    throw new Error('browser_tunnel_execution_host_unsupported')
  }
  return host
}

export function parseBrowserNetworkExecutionHostKey(key: string): BrowserNetworkExecutionHost {
  let tuple: unknown
  try {
    tuple = JSON.parse(key)
  } catch {
    throw new Error('browser_tunnel_execution_host_key_invalid')
  }
  const candidate =
    Array.isArray(tuple) && tuple[0] === 'native' && tuple.length === 3
      ? { kind: 'native', runtimeId: tuple[1], revision: tuple[2] }
      : Array.isArray(tuple) && tuple[0] === 'ssh' && tuple.length === 4
        ? {
            kind: 'ssh',
            targetId: tuple[1],
            providerEpoch: tuple[2],
            connectionGeneration: tuple[3]
          }
        : null
  const parsed = BrowserNetworkExecutionHost.safeParse(candidate)
  if (!parsed.success || browserNetworkExecutionHostKey(parsed.data) !== key) {
    throw new Error('browser_tunnel_execution_host_key_invalid')
  }
  return parsed.data
}

export function resolveNativeBrowserNetworkExecutionRoute(
  context: BrowserNetworkExecutionRouteContext
): BrowserNetworkExecutionRoute {
  const host = context.executionHost
  if (
    host.kind !== 'native' ||
    host.runtimeId !== context.runtimeId ||
    host.revision !== context.runtimeRevision
  ) {
    throw new Error('browser_tunnel_execution_host_mismatch')
  }
  return {
    key: browserNetworkExecutionHostKey(host),
    connect: connectNativeBrowserNetworkTarget,
    isValid: () => true,
    close: () => {}
  }
}

const nativeDialer: BrowserNetworkTunnelDialer = {
  connect: (target) => connect({ ...target, allowHalfOpen: true }),
  openTransport: openConnectedSocket
}

const guardedNativeDialer: BrowserNetworkTunnelDialer = {
  ...nativeDialer,
  connect: (target) => connect({ ...target, allowHalfOpen: true, lookup: guardedLookup(target) })
}

// Settle on connect so an immediate dial error (emitted on nextTick) cannot outrun its listener.
export function openConnectedSocket(
  endpoint: BrowserNetworkTunnelOpen,
  signal: AbortSignal
): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ ...endpoint, allowHalfOpen: true })
    const abandon = (): void => {
      socket.destroy()
      reject(new Error('browser_tunnel_proxy_connect_abandoned'))
    }
    const fail = (error: Error): void => {
      signal.removeEventListener('abort', abandon)
      reject(error)
    }
    signal.addEventListener('abort', abandon, { once: true })
    socket.on('error', fail)
    // Keep fail attached: an error between connect and the caller's listeners must not go uncaught.
    socket.once('connect', () => {
      signal.removeEventListener('abort', abandon)
      resolve(socket)
    })
  })
}

export function connectNativeBrowserNetworkTarget(
  target: BrowserNetworkTunnelOpen,
  env: Record<string, string | undefined> = process.env
): BrowserNetworkTunnelSocket {
  const enforced = !isBrowserTunnelPolicyDisabled(env)
  const reason = enforced ? browserTunnelTargetBlockReason(target.host, target.port) : null
  if (reason) {
    auditBrowserTunnelDestinationBlocked(target.host, target.port, reason)
    throw new BrowserTunnelDestinationBlockedError(reason)
  }
  return connectThroughBrowserNetworkTunnelProxy(
    target,
    selectBrowserNetworkTunnelProxy(target, readNetworkProxySettings(), env),
    enforced ? guardedNativeDialer : nativeDialer
  )
}

// Paired clients choose these destinations, so the host refuses metadata and its own Quirky listeners.
function guardedLookup(target: BrowserNetworkTunnelOpen) {
  return createBrowserTunnelGuardedLookup(target.port, (reason) =>
    auditBrowserTunnelDestinationBlocked(target.host, target.port, reason)
  )
}

/** SSH routes egress elsewhere; they still must not hand out that machine's metadata. */
export function guardRemoteBrowserNetworkConnect(
  connectTarget: BrowserNetworkExecutionRoute['connect'],
  env: Record<string, string | undefined> = process.env
): BrowserNetworkExecutionRoute['connect'] {
  if (isBrowserTunnelPolicyDisabled(env)) {
    return connectTarget
  }
  return (target) => {
    const reason = browserTunnelRemoteTargetBlockReason(target.host)
    if (reason) {
      auditBrowserTunnelDestinationBlocked(target.host, target.port, reason)
      throw new BrowserTunnelDestinationBlockedError(reason)
    }
    return connectTarget(target)
  }
}

const LOOPBACK_ANSWERS: readonly LookupAddress[] = [
  { address: '127.0.0.1', family: 4 },
  { address: '::1', family: 6 }
]

// `localhost` answers only with loopback here, whatever the host's resolver or hosts file says.
function loopbackOnlyLookup(
  _hostname: string,
  options: LookupOptions,
  callback: (
    error: NodeJS.ErrnoException | null,
    address: string | LookupAddress[],
    family?: number
  ) => void
): void {
  const answers = LOOPBACK_ANSWERS.filter(
    (answer) => !options.family || answer.family === options.family
  )
  if (options.all) {
    callback(null, answers)
    return
  }
  callback(null, answers[0]!.address, answers[0]!.family)
}

/** Dials this host's own loopback directly: a proxy would carry it to another machine's localhost. */
export function connectNativeLoopbackTarget(
  target: BrowserNetworkTunnelOpen,
  env: Record<string, string | undefined> = process.env
): BrowserNetworkTunnelSocket {
  if (!isBrowserTunnelPolicyDisabled(env)) {
    const reason = browserTunnelTargetBlockReason(target.host, target.port)
    if (reason) {
      auditBrowserTunnelDestinationBlocked(target.host, target.port, reason)
      throw new BrowserTunnelDestinationBlockedError(reason)
    }
  }
  return connect({ ...target, allowHalfOpen: true, lookup: loopbackOnlyLookup })
}
