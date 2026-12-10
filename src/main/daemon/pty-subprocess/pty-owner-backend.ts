import type { IPty } from 'node-pty'
import { RustPtyHostUnavailableError, spawnRustDaemonPty } from './rust-pty-host-client'
import type { RustPtyHandle } from './rust-pty-handle'
import {
  logNodePtyFallback,
  requireExecutableTerminalHost,
  resolveOptionalTerminalHost,
  resolveStandaloneTerminalHost
} from './standalone-terminal-host-path'

type PtyOwnerOptions = {
  cwd: string
  name: string
  cols: number
  rows: number
  env: Record<string, string>
  signal?: AbortSignal
  useConptyDll?: boolean
}

export type SpawnedPtyOwner =
  | { backend: 'rust'; pty: RustPtyHandle }
  | { backend: 'node'; pty: IPty }

export async function spawnDaemonPtyOwner(
  file: string,
  args: string[],
  options: PtyOwnerOptions,
  preflightFallback?: () => void
): Promise<SpawnedPtyOwner> {
  const requiredHost = resolveStandaloneTerminalHost()
  if (requiredHost) {
    requireExecutableTerminalHost(requiredHost)
    return { backend: 'rust', pty: await spawnRustDaemonPty(requiredHost, file, args, options) }
  }
  const optionalHost = resolveOptionalTerminalHost()
  const { signal, ...spawnOptions } = options
  if (optionalHost) {
    try {
      return { backend: 'rust', pty: await spawnRustDaemonPty(optionalHost, file, args, options) }
    } catch (error) {
      signal?.throwIfAborted()
      if (!(error instanceof RustPtyHostUnavailableError)) {
        throw error
      }
      logNodePtyFallback(error)
      preflightFallback?.()
    }
  }
  // Standalone Bun installs do not ship the node-pty addon.
  const { spawn } = await import('node-pty')
  signal?.throwIfAborted()
  return { backend: 'node', pty: spawn(file, args, spawnOptions) }
}
