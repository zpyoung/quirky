/** Which command runs the stdio bridge on a host, and whether it can run there at all. */
import {
  QuirkydHostUnsupportedError,
  QuirkydStdioBridgeUnavailableError
} from '../quirkyd/quirkyd-host-unavailable'
import { quirkydPosixStdioBridgeCommand } from '../managed-server/lifecycle/quirkyd-stdio-bridge-script'
import {
  QuirkydStdioBridgeDecoder,
  type QuirkydStdioBridgeSignal
} from '../managed-server/lifecycle/quirkyd-stdio-bridge-stream'
import type { QuirkydHostTransport } from './quirkyd-host-transport'
import type { RemoteCommandChannel } from '../managed-server/install/remote-install-transport'
import { detectRemoteHostPlatform } from './ssh-remote-platform-detection'

export type QuirkydStdioBridge = {
  command: string
}

export const QUIRKYD_STDIO_BRIDGE_CHECK_TIMEOUT_MS = 20_000
const MAX_STDERR_TAIL_CHARS = 2_000
const COMMAND_NOT_FOUND_EXIT = 127

export async function resolveQuirkydStdioBridge(
  conn: QuirkydHostTransport,
  port: number
): Promise<QuirkydStdioBridge> {
  const host = await detectRemoteHostPlatform(conn)
  if (!host) {
    throw new QuirkydHostUnsupportedError(
      'Quirky’s server doesn’t support this SSH host’s platform.'
    )
  }
  return { command: quirkydPosixStdioBridgeCommand(port) }
}

export function openQuirkydStdioBridgeChannel(
  conn: QuirkydHostTransport,
  bridge: QuirkydStdioBridge
): Promise<RemoteCommandChannel> {
  return conn.exec(bridge.command)
}

function closeQuietly(channel: RemoteCommandChannel): void {
  try {
    channel.close()
  } catch {
    // Already closed.
  }
}

/**
 * Runs the bridge once. Any sentinel proves it runs, even when quirkyd's port refused it. Only an
 * exit the host reported without one is proof it can't run; anything else is unverifiable.
 */
export async function checkQuirkydStdioBridge(
  conn: QuirkydHostTransport,
  bridge: QuirkydStdioBridge,
  timeoutMs = QUIRKYD_STDIO_BRIDGE_CHECK_TIMEOUT_MS
): Promise<'running' | 'unverifiable'> {
  let channel: RemoteCommandChannel
  try {
    channel = await openQuirkydStdioBridgeChannel(conn, bridge)
  } catch {
    return 'unverifiable'
  }
  const decoder = new QuirkydStdioBridgeDecoder()
  let stderr = ''
  let exitCode: number | null = null
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => settle('unverifiable'), timeoutMs)
    function settle(verdict: 'running' | 'unverifiable' | Error): void {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      closeQuietly(channel)
      decoder.destroy()
      if (verdict instanceof Error) {
        reject(verdict)
      } else {
        resolve(verdict)
      }
    }
    const unavailable = (detail: string): Error =>
      new QuirkydStdioBridgeUnavailableError(
        `The SSH host could not run the stdio bridge for this host’s Quirky server: ${detail}`
      )
    decoder.on('signal', (signal: QuirkydStdioBridgeSignal) => {
      settle(signal === 'no-node' ? unavailable('no pinned Node runtime') : 'running')
    })
    decoder.on('error', () => settle('unverifiable'))
    decoder.resume()
    channel.pipe(decoder)
    channel.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-MAX_STDERR_TAIL_CHARS)
    })
    channel.on('exit', (code: unknown) => {
      exitCode = typeof code === 'number' ? code : null
    })
    channel.on('close', () => {
      // Why only command-not-found: a lost channel, or a script cut short (a concurrent host-script
      // write, a killed Node), proves nothing permanent about the host.
      settle(
        exitCode === COMMAND_NOT_FOUND_EXIT
          ? unavailable(`exit ${exitCode}${stderr.trim() ? `: ${stderr.trim()}` : ''}`)
          : 'unverifiable'
      )
    })
    channel.on('error', () => settle('unverifiable'))
  })
}
