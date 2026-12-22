import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { encodeNdjson } from './ndjson'
import { ptySpawnHealthPlatformCoverage } from './daemon-health-identity'
import { daemonSocketDirIsTrusted } from './daemon-socket-endpoint-path'
import {
  PROTOCOL_VERSION,
  type HelloMessage,
  type HelloResponse,
  type SystemResolverHealth
} from './types'

const HEALTH_CHECK_TIMEOUT_MS = 3_000
const RESOLVER_HEALTH_CHECK_TIMEOUT_MS = 3_000
// Why: e2e forces the failed-health preserve path without SIGSTOP races —
// a stopped daemon also blocks listSessions, so the unhealthy guard cannot
// verify live sessions until SIGCONT, which is flaky under CI load.
export const E2E_FORCE_DAEMON_HEALTH_UNREACHABLE_ENV = 'QUIRKY_E2E_FORCE_DAEMON_HEALTH_UNREACHABLE'

// 'rejected' means the daemon answered and refused the handshake (bad token,
// foreign protocol) — it can never be adopted, unlike 'unreachable', which
// also covers a live-but-wedged daemon that simply missed the RPC budget.
export type DaemonHealth = 'healthy' | 'unreachable' | 'rejected' | 'pty-spawn-unhealthy'

export type DaemonHealthCheck = {
  verdict: DaemonHealth
  coverage: 'pty-spawn' | 'handshake'
}

type DaemonProbe<T> = {
  socketPath: string
  tokenPath: string
  protocolVersion: number
  clientId: string
  request: { id: string; type: string }
  timeoutMs: number
  /** Whether a peer that hangs up settles at once instead of using the rest of the budget. */
  settleOnClose: boolean
  unavailable: T
  rejected: T
  readReply: (message: Record<string, unknown>) => T
}

/** Opens a one-shot control socket, says hello, sends one request and settles exactly once. */
function probeDaemon<T>(probe: DaemonProbe<T>): Promise<T> {
  return new Promise((resolve) => {
    let token: string
    try {
      token = readFileSync(probe.tokenPath, 'utf8').trim()
    } catch {
      resolve(probe.unavailable)
      return
    }

    let settled = false
    let sock: Socket | null = null
    let buffer = ''
    const settle = (result: T): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      sock?.off('error', onError)
      sock?.off('close', onError)
      sock?.off('connect', onConnect)
      sock?.off('data', onData)
      sock?.destroy()
      resolve(result)
    }
    const onError = (): void => settle(probe.unavailable)
    const onConnect = (): void => {
      const hello: HelloMessage = {
        type: 'hello',
        version: probe.protocolVersion,
        token,
        clientId: probe.clientId,
        role: 'control'
      }
      sock?.write(encodeNdjson(hello))
    }
    const onData = (chunk: Buffer): void => {
      if (settled) {
        return
      }
      buffer += chunk.toString()
      for (;;) {
        const newlineIdx = buffer.indexOf('\n')
        if (newlineIdx === -1) {
          break
        }
        const line = buffer.slice(0, newlineIdx)
        buffer = buffer.slice(newlineIdx + 1)
        if (!line) {
          continue
        }

        let message: Record<string, unknown>
        try {
          message = JSON.parse(line) as Record<string, unknown>
        } catch {
          settle(probe.rejected)
          return
        }

        if (message.type === 'hello') {
          if (!(message as HelloResponse).ok) {
            settle(probe.rejected)
            return
          }
          sock?.write(encodeNdjson(probe.request))
          continue
        }

        if (message.id === probe.request.id) {
          settle(probe.readReply(message))
          return
        }
      }
    }
    const timer = setTimeout(onError, probe.timeoutMs)

    if (!daemonSocketDirIsTrusted(probe.socketPath)) {
      settle(probe.unavailable)
      return
    }
    sock = connect({ path: probe.socketPath })
    sock.on('error', onError)
    if (probe.settleOnClose) {
      sock.on('close', onError)
    }
    sock.on('connect', onConnect)
    sock.on('data', onData)
  })
}

function readPtySpawnHealthCoverage(
  payload: unknown,
  fallback: DaemonHealthCheck['coverage']
): DaemonHealthCheck['coverage'] {
  if (typeof payload !== 'object' || payload === null) {
    return fallback
  }
  const coverage = 'coverage' in payload ? payload.coverage : undefined
  return coverage === 'pty-spawn' || coverage === 'handshake' ? coverage : fallback
}

export function checkDaemonHealthWithCoverage(
  socketPath: string,
  tokenPath: string
): Promise<DaemonHealthCheck> {
  // Older Windows daemons answered this RPC without spawning; an absent optional coverage
  // field must preserve that weaker meaning during adoption.
  const fallbackCoverage = ptySpawnHealthPlatformCoverage()
  const unavailable: DaemonHealthCheck = { verdict: 'unreachable', coverage: fallbackCoverage }
  if (process.env[E2E_FORCE_DAEMON_HEALTH_UNREACHABLE_ENV] === '1') {
    return Promise.resolve(unavailable)
  }

  if (process.platform !== 'win32' && !existsSync(socketPath)) {
    return Promise.resolve(unavailable)
  }

  return probeDaemon<DaemonHealthCheck>({
    socketPath,
    tokenPath,
    protocolVersion: PROTOCOL_VERSION,
    clientId: 'health-check',
    // Why: a protocol-live daemon with a stale cwd or node-pty helper
    // will answer ping but cannot create terminals, so reuse must check
    // the PTY spawn prerequisites too.
    request: { id: 'health-1', type: 'ptySpawnHealth' },
    timeoutMs: HEALTH_CHECK_TIMEOUT_MS,
    settleOnClose: false,
    unavailable,
    rejected: { verdict: 'rejected', coverage: fallbackCoverage },
    readReply: (message) => ({
      verdict: message.ok === true ? 'healthy' : 'pty-spawn-unhealthy',
      coverage: readPtySpawnHealthCoverage(message.payload, fallbackCoverage)
    })
  })
}

export async function checkDaemonHealth(
  socketPath: string,
  tokenPath: string
): Promise<DaemonHealth> {
  return (await checkDaemonHealthWithCoverage(socketPath, tokenPath)).verdict
}

export async function healthCheckDaemon(socketPath: string, tokenPath: string): Promise<boolean> {
  return (await checkDaemonHealth(socketPath, tokenPath)) === 'healthy'
}

function isSystemResolverHealth(value: unknown): value is SystemResolverHealth {
  return value === 'healthy' || value === 'unhealthy' || value === 'unknown'
}

export function getMacDaemonSystemResolverHealth(
  socketPath: string,
  tokenPath: string,
  protocolVersion = PROTOCOL_VERSION
): Promise<SystemResolverHealth> {
  if (process.platform !== 'darwin') {
    return Promise.resolve('unknown')
  }

  if (!existsSync(socketPath)) {
    return Promise.resolve('unknown')
  }

  return probeDaemon<SystemResolverHealth>({
    socketPath,
    tokenPath,
    protocolVersion,
    // unique per probe: the daemon evicts an older control socket that reuses a clientId
    clientId: `resolver-health-check-${randomUUID()}`,
    // Why: the daemon must report health from inside its own process;
    // external launchctl bsexec probes can misclassify healthy PTYs.
    request: { id: 'resolver-health-1', type: 'systemResolverHealth' },
    timeoutMs: RESOLVER_HEALTH_CHECK_TIMEOUT_MS,
    settleOnClose: true,
    unavailable: 'unknown',
    rejected: 'unknown',
    readReply: (message) => {
      if (!message.ok || typeof message.payload !== 'object' || message.payload === null) {
        return 'unknown'
      }
      const health = 'health' in message.payload ? message.payload.health : undefined
      return isSystemResolverHealth(health) ? health : 'unknown'
    }
  })
}
