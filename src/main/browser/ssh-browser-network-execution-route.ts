import type { DirectSshAuthority, SshProviderEpoch } from '../../shared/ssh-types'
import type { SshConnection } from '../ssh/connection/ssh-connection'
import type { SshConnectionManager } from '../ssh/connection/ssh-connection-manager'
import type { Client as SshClient, ClientChannel } from 'ssh2'
import type { BrowserNetworkTunnelOpen } from '../../shared/browser-network-tunnel-protocol'
import {
  loadHostProxyEnvironment,
  readSshHostProxyEnvironment
} from '../ssh/ssh-host-proxy-environment'
import {
  startSystemSshDynamicForwardProcess,
  type SystemSshDynamicForwardProcess
} from '../ssh/system-transport/system-ssh-dynamic-forward-process'
import { BrowserNetworkDeferredSocket } from './browser-network-deferred-socket'
import {
  browserNetworkExecutionHostKey,
  type BrowserNetworkExecutionRoute,
  type BrowserNetworkExecutionRouteContext,
  openConnectedSocket
} from './browser-network-execution-route'
import {
  connectThroughBrowserNetworkTunnelProxy,
  type BrowserNetworkTunnelDialer
} from './browser-network-tunnel-proxy-connect'
import {
  selectBrowserNetworkTunnelProxy,
  type BrowserNetworkTunnelProxy
} from './browser-network-tunnel-proxy-selection'
import type { BrowserNetworkTunnelSocket } from './browser-network-tunnel-stream-state'
import { openExecutionRouteSocketAsDuplex } from './execution-route-socket-duplex'
import { probeSsh2BrowserEgress, probeSystemSshBrowserEgress } from './ssh-browser-egress-probe'
import { launchSshBrowserNetworkRelay } from './ssh-browser-network-relay-launch'
import { attachSshBrowserNetworkRelay } from './ssh-browser-network-relay-tunnel'
import { SystemSshSocksClientSocket } from './system-ssh-socks-client-socket'

export type SshBrowserNetworkExecutionRouteDependencies = {
  connectionManager: Pick<SshConnectionManager, 'getConnection'>
  isCurrentAuthority: (authority: DirectSshAuthority) => boolean
  registerAuthorityAbort: (authority: DirectSshAuthority, controller: AbortController) => () => void
  startDynamicForward?: (
    connection: SshConnection,
    signal: AbortSignal
  ) => Promise<SystemSshDynamicForwardProcess>
  launchHostRelay?: (connection: SshConnection, signal: AbortSignal) => Promise<ClientChannel>
  readHostProxyEnvironment?: (
    connection: SshConnection,
    signal: AbortSignal
  ) => Promise<Record<string, string>>
}

type EgressTransport = {
  dialer: BrowserNetworkTunnelDialer
  isValid: () => boolean
  close?: () => void | Promise<void>
}

export async function resolveSshBrowserNetworkExecutionRoute(
  context: BrowserNetworkExecutionRouteContext,
  dependencies: SshBrowserNetworkExecutionRouteDependencies
): Promise<BrowserNetworkExecutionRoute> {
  const host = context.executionHost
  if (host.kind !== 'ssh') {
    throw new Error('browser_tunnel_execution_host_mismatch')
  }
  const authority: DirectSshAuthority = {
    targetId: host.targetId,
    // SAFETY: provider epochs are validated by the captured SSH authority below.
    providerEpoch: host.providerEpoch as SshProviderEpoch,
    connectionGeneration: host.connectionGeneration
  }
  const connection = dependencies.connectionManager.getConnection(host.targetId)
  if (
    connection?.getState().status !== 'connected' ||
    !dependencies.isCurrentAuthority(authority)
  ) {
    throw new Error('browser_tunnel_execution_host_unavailable')
  }
  const invalidation = new AbortController()
  const { signal } = invalidation
  const removeAuthorityAbort = dependencies.registerAuthorityAbort(authority, invalidation)
  const abort = (): void => invalidation.abort()
  context.signal?.addEventListener('abort', abort, { once: true })
  if (context.signal?.aborted) {
    abort()
  }
  const release = (): void => {
    context.signal?.removeEventListener('abort', abort)
    removeAuthorityAbort()
    abort()
  }
  const client = connection.getClient()
  const isCurrent = (): boolean =>
    !signal.aborted &&
    connection.getClient() === client &&
    connection.getState().status === 'connected' &&
    dependencies.connectionManager.getConnection(host.targetId) === connection &&
    dependencies.isCurrentAuthority(authority)
  let transport: EgressTransport | undefined
  let forwardingBlocked = false
  try {
    if (!isCurrent()) {
      throw new Error('browser_tunnel_execution_host_stale')
    }
    const hostProxyEnvironment = await loadHostProxyEnvironment(
      (probeSignal) =>
        (dependencies.readHostProxyEnvironment ?? readSshHostProxyEnvironment)(
          connection,
          probeSignal
        ),
      signal
    )
    if (!isCurrent()) {
      throw new Error('browser_tunnel_execution_host_stale')
    }
    if (client) {
      transport = { dialer: ssh2Dialer(client, isCurrent), isValid: isCurrent }
      forwardingBlocked = (await probeSsh2BrowserEgress(client, signal)) === 'refused'
    } else if (connection.usesSystemSshTransport()) {
      const forward = await (dependencies.startDynamicForward ?? defaultStartDynamicForward)(
        connection,
        signal
      )
      transport = systemSshTransport(forward, abort)
      forwardingBlocked = (await probeSystemSshBrowserEgress(forward, signal)) === 'refused'
    } else {
      throw new Error('browser_tunnel_execution_host_unavailable')
    }
    if (!isCurrent() || !transport.isValid()) {
      throw new Error('browser_tunnel_execution_host_stale')
    }
    if (forwardingBlocked) {
      const channel = await (dependencies.launchHostRelay ?? launchSshBrowserNetworkRelay)(
        connection,
        signal
      ).catch(() => null)
      if (channel) {
        const forward = transport
        transport = attachSshBrowserNetworkRelay(channel, abort)
        await forward.close?.()
        forwardingBlocked = false
      }
    }
    if (!isCurrent() || !transport.isValid()) {
      throw new Error('browser_tunnel_execution_host_stale')
    }
    return createRoute(browserNetworkExecutionHostKey(host), transport, {
      signal,
      isCurrent,
      release,
      forwardingBlocked,
      selectProxy: (target) => selectBrowserNetworkTunnelProxy(target, null, hostProxyEnvironment())
    })
  } catch (error) {
    release()
    await transport?.close?.()
    throw error
  }
}

function createRoute(
  key: string,
  transport: EgressTransport,
  options: {
    signal: AbortSignal
    isCurrent: () => boolean
    release: () => void
    forwardingBlocked: boolean
    selectProxy: (target: BrowserNetworkTunnelOpen) => BrowserNetworkTunnelProxy
  }
): BrowserNetworkExecutionRoute {
  const sockets = new Set<BrowserNetworkTunnelSocket>()
  const { promise: whenInvalidated, resolve } = Promise.withResolvers<void>()
  options.signal.addEventListener('abort', () => resolve(), { once: true })
  let closed = false
  const isValid = (): boolean => !closed && options.isCurrent() && transport.isValid()
  return {
    key,
    forwardingBlocked: options.forwardingBlocked,
    isValid,
    whenInvalidated,
    connect: (target) => {
      if (!isValid()) {
        const socket = new BrowserNetworkDeferredSocket()
        queueMicrotask(() => socket.fail(new Error('browser_tunnel_execution_host_stale')))
        return socket
      }
      const socket = connectThroughBrowserNetworkTunnelProxy(
        target,
        options.selectProxy(target),
        transport.dialer
      )
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
      return socket
    },
    close: () => {
      if (closed) {
        return
      }
      closed = true
      options.release()
      for (const socket of sockets) {
        socket.destroy()
      }
      sockets.clear()
      return transport.close?.()
    }
  }
}

function ssh2Dialer(client: SshClient, isCurrent: () => boolean): BrowserNetworkTunnelDialer {
  const forwardOut = (target: BrowserNetworkTunnelOpen): Promise<ClientChannel> =>
    new Promise((resolve, reject) => {
      if (!isCurrent()) {
        reject(new Error('browser_tunnel_execution_host_stale'))
        return
      }
      client.forwardOut('127.0.0.1', 0, target.host, target.port, (error, channel) => {
        if (error) {
          reject(error)
        } else if (!isCurrent()) {
          channel.close()
          reject(new Error('browser_tunnel_execution_host_stale'))
        } else {
          resolve(channel)
        }
      })
    })
  return {
    connect: (target) => {
      const socket = new BrowserNetworkDeferredSocket()
      void forwardOut(target).then(
        (channel) => socket.attach(channel),
        (error: unknown) => socket.fail(error instanceof Error ? error : new Error(String(error)))
      )
      return socket
    },
    openTransport: forwardOut
  }
}

function systemSshTransport(
  forward: SystemSshDynamicForwardProcess,
  onExit: () => void
): EgressTransport {
  const forwardTo = (target: BrowserNetworkTunnelOpen): SystemSshSocksClientSocket =>
    new SystemSshSocksClientSocket(target, (signal) =>
      openConnectedSocket({ host: '127.0.0.1', port: forward.localPort }, signal)
    )
  forward.process.once('exit', onExit)
  forward.process.once('error', onExit)
  return {
    isValid: () => forward.process.exitCode === null && forward.process.signalCode === null,
    dialer: {
      connect: forwardTo,
      openTransport: async (endpoint, signal) => {
        signal.throwIfAborted()
        const socket = forwardTo(endpoint)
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
    },
    close: async () => {
      forward.process.off('exit', onExit)
      forward.process.off('error', onExit)
      forward.dispose()
      await forward.close()
    }
  }
}

function defaultStartDynamicForward(
  connection: SshConnection,
  signal: AbortSignal
): Promise<SystemSshDynamicForwardProcess> {
  return startSystemSshDynamicForwardProcess(
    connection.getTarget(),
    { ...connection.getSystemSshBuildArgsOptions(), logChannelFailures: true },
    signal
  )
}
