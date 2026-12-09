import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { isBunCompiledExecutable } from '../../../shared/bun-compiled-executable'
import { QUIRKYD_STANDALONE_FILENAME } from '../../../shared/quirkyd-artifacts'
import { stripDaemonLaunchEnvironment, TERMINAL_HOST_BIN_ENV } from '../daemon-child-environment'

let daemonTerminalHostBin: string | undefined

export function consumeStandaloneTerminalHostEnvironment(): void {
  // Bun has already selected interpreter mode; only the host path is needed after startup.
  daemonTerminalHostBin = process.env[TERMINAL_HOST_BIN_ENV]
  stripDaemonLaunchEnvironment(process.env)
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
  return join(dirname(executable), 'bin', 'quirky-terminal-host')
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
