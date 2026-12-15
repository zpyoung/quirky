import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { isBunCompiledExecutable } from '../../../shared/bun-compiled-executable'
import { QUIRKYD_STANDALONE_FILENAME } from '../../../shared/quirkyd-artifacts'
import { stripDaemonLaunchEnvironment, TERMINAL_HOST_BIN_ENV } from '../daemon-child-environment'
import type { DaemonFileLog } from '../daemon-file-log'

export const TERMINAL_HOST_EXECUTABLE_NAME = 'quirky-terminal-host'

let daemonTerminalHostBin: string | undefined
let logFallback: DaemonFileLog['log'] | undefined
let lastFallbackReason: string | undefined

export function consumeDaemonTerminalHostEnvironment(
  log?: DaemonFileLog['log'],
  runningEntry?: string
): void {
  if (process.platform === 'darwin' && process.arch !== 'arm64') {
    throw new Error('The macOS terminal daemon requires Apple silicon and a native arm64 runtime.')
  }
  logFallback = log
  // On Node the bundled entry, not an inherited override, selects the executable.
  daemonTerminalHostBin =
    runningEntry && process.platform === 'darwin' && !process.versions.bun
      ? inferDaemonTerminalHost(runningEntry)
      : process.env[TERMINAL_HOST_BIN_ENV]
  stripDaemonLaunchEnvironment(process.env)
}

function inferDaemonTerminalHost(entry: string): string {
  const directory = dirname(entry)
  const out = dirname(directory)
  if (basename(directory) === 'main' && basename(out) === 'out') {
    const root = dirname(out)
    if (basename(root) === 'app.asar.unpacked') {
      return join(dirname(root), 'bin', TERMINAL_HOST_EXECUTABLE_NAME)
    }
    if (basename(root) === 'daemon' && basename(dirname(root)) === 'Resources') {
      return join(root, 'bin', TERMINAL_HOST_EXECUTABLE_NAME)
    }
    return join(
      root,
      'native',
      TERMINAL_HOST_EXECUTABLE_NAME,
      '.build',
      'darwin-arm64',
      TERMINAL_HOST_EXECUTABLE_NAME
    )
  }
  return join(directory, 'bin', TERMINAL_HOST_EXECUTABLE_NAME)
}

export function resolveOptionalTerminalHost(): string | undefined {
  return process.platform === 'darwin' && !process.versions.bun ? daemonTerminalHostBin : undefined
}

export function logNodePtyFallback(error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error)
  if (lastFallbackReason !== reason) {
    lastFallbackReason = reason
    logFallback?.('rust-pty-host-fallback', { reason })
    console.warn(`[daemon] Rust PTY host unavailable; using node-pty: ${reason}`)
  }
}

/** Standalone has no node-pty fallback, including when its daemon runs a disk JS entry. */
export function resolveStandaloneTerminalHost(): string | null {
  if (process.platform !== 'darwin' || !process.versions.bun) {
    return null
  }
  const supplied = daemonTerminalHostBin ?? process.env[TERMINAL_HOST_BIN_ENV]
  if (supplied !== undefined) {
    if (!isAbsolute(supplied)) {
      throw new Error(`${TERMINAL_HOST_BIN_ENV} must be an absolute path`)
    }
    return supplied
  }
  const executable = realpathSync(process.execPath)
  if (!isBunCompiledExecutable() && basename(executable) !== QUIRKYD_STANDALONE_FILENAME) {
    return null
  }
  return join(dirname(executable), 'bin', TERMINAL_HOST_EXECUTABLE_NAME)
}

export function requireExecutableTerminalHost(path: string): void {
  try {
    if (statSync(path).isFile()) {
      accessSync(path, constants.X_OK)
      return
    }
  } catch (cause) {
    throw new Error(`Standalone quirkyd requires an executable terminal host at ${path}`, { cause })
  }
  throw new Error(`Standalone quirkyd requires an executable terminal host at ${path}`)
}
