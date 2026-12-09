import type { LookupAddress, LookupOptions } from 'node:dns'
import { connect } from 'node:net'
import { BrowserNetworkExecutionHost } from '../../shared/browser-network-execution-host'
import type { BrowserNetworkTunnelOpen } from '../../shared/browser-network-tunnel-protocol'
import type { BrowserNetworkTunnelSocket } from './browser-network-tunnel-stream-state'
import { readNetworkProxySettings } from './browser-network-proxy-settings-source'
import { selectBrowserNetworkTunnelProxy } from './browser-network-tunnel-proxy-selection'
import { HttpConnectTunnelSocket } from './http-connect-tunnel-socket'
import { SystemSshSocksClientSocket } from './system-ssh-socks-client-socket'
import {
  auditBrowserTunnelDestinationBlocked,
  browserTunnelRemoteTargetBlockReason,
  browserTunnelTargetBlockReason,
  BrowserTunnelDestinationBlockedError,
  createBrowserTunnelGuardedLookup,
  isBrowserTunnelPolicyDisabled
} from './browser-network-tunnel-destination-policy'

export type BrowserNetworkExecutionRoute = {
  key: string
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
  if (host.kind === 'wsl') {
    return JSON.stringify(['wsl', host.runtimeId, host.revision, host.distro])
  }
  return JSON.stringify(['ssh', host.targetId, host.providerEpoch, host.connectionGeneration])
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
      : Array.isArray(tuple) && tuple[0] === 'wsl' && tuple.length === 4
        ? { kind: 'wsl', runtimeId: tuple[1], revision: tuple[2], distro: tuple[3] }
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

/** Dials a tunnel destination from this host the way its own browser would: through its proxy. */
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
  const proxy = selectBrowserNetworkTunnelProxy(target, readNetworkProxySettings(), env)
  if (proxy.kind === 'http') {
    return new HttpConnectTunnelSocket(proxy.url, target)
  }
  if (proxy.kind === 'socks5' && !proxy.url.username && !proxy.url.password) {
    return new SystemSshSocksClientSocket(
      { host: proxy.url.hostname.replace(/^\[|\]$/g, ''), port: Number(proxy.url.port) || 1080 },
      target
    )
  }
  if (proxy.kind !== 'direct') {
    // Why throw, not dial direct: a host that requires a proxy must not leak traffic around it.
    throw new Error('browser_tunnel_proxy_unsupported')
  }
  return connect({
    ...target,
    allowHalfOpen: true,
    ...(enforced ? { lookup: guardedLookup(target) } : {})
  })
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
