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

export async function withDaemonPtyOwner<T>(
  file: string,
  args: string[],
  options: PtyOwnerOptions,
  bind: (owner: SpawnedPtyOwner) => T,
  preflightFallback?: () => void
): Promise<T> {
  const requiredHost = resolveStandaloneTerminalHost()
  if (requiredHost) {
    requireExecutableTerminalHost(requiredHost)
    return bind({
      backend: 'rust',
      pty: await spawnRustDaemonPty(requiredHost, file, args, options)
    })
  }
  const optionalHost = resolveOptionalTerminalHost()
  const { signal, ...spawnOptions } = options
  if (optionalHost) {
    let pty: RustPtyHandle | undefined
    try {
      pty = await spawnRustDaemonPty(optionalHost.path, file, args, {
        ...options,
        verifyInstalledSignature: optionalHost.verifyInstalledSignature
      })
    } catch (error) {
      signal?.throwIfAborted()
      if (!(error instanceof RustPtyHostUnavailableError)) {
        throw error
      }
      logNodePtyFallback(error)
      preflightFallback?.()
    }
    if (pty) {
      return bind({ backend: 'rust', pty })
    }
  }
  // Standalone Bun installs do not ship the node-pty addon.
  const { spawn } = await import('node-pty')
  signal?.throwIfAborted()
  return bind({ backend: 'node', pty: spawn(file, args, spawnOptions) })
}
