/**
 * The PATH entry through which an Quirky-launched child reaches THIS app's own CLI.
 *
 * Extracted from `buildPtyHostEnv` so the structured-session lane can apply the identical
 * treatment. A structured worker has no PTY, but its provider child runs `quirky orchestration ...`
 * exactly like a PTY worker's agent does, and it was inheriting the ambient PATH instead. On
 * packaged Linux that made bare `quirky` resolve to GNOME's /usr/bin/quirky screen reader, because
 * Quirky's Linux CLI installs as `quirky-ide` to avoid claiming that name (stablyai/orca#7904); on
 * packaged macOS it reached this app's bundled CLI only if the user had separately
 * registered the CLI globally.
 *
 * `platform` is a test seam only: production leaves it unset and reads `process.platform`, so
 * every branch behaves exactly as it did inside `buildPtyHostEnv`.
 */

import { delimiter, dirname, join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-environment'
import { readInheritedPath } from '../ipc/pty/host-env/path'
import { getBundledLauncherPath } from './bundled-cli-launcher-path'
import { DEV_COMMAND_NAME } from './cli-install-constants'

export type QuirkyCliChildPathOptions = {
  isPackaged: boolean
  userDataPath: string
  resourcesPath?: string | null
  /** Test seam — production reads the real platform, which is what every branch below assumes. */
  platform?: NodeJS.Platform
}

/**
 * Mutates `env` in place, prepending the directory that makes bare `quirky` this app's CLI. Returns
 * the absolute launcher in that directory, or null when none was prepended: a child whose shell
 * rebuilds PATH (a login shell reordering it behind a global install) can still name this app's
 * CLI by path.
 */
export function prependQuirkyCliDirToChildPath(
  env: Record<string, string>,
  opts: QuirkyCliChildPathOptions
): string | null {
  const platform = opts.platform ?? process.platform
  delete env.QUIRKY_CLI_BIN_DIR
  const hostLauncher = hasAppEnvironment() ? getAppEnvironment().getCliLauncherPath?.() : null
  if (hostLauncher) {
    const binDir = dirname(hostLauncher)
    const inheritedEntries = readInheritedPath(env)
      .split(delimiter)
      .filter((entry) => entry.length > 0 && entry !== binDir)
    env.PATH = [binDir, ...inheritedEntries].join(delimiter)
    env.QUIRKY_CLI_BIN_DIR = binDir
    env.QUIRKY_USER_DATA_PATH = opts.userDataPath
    env.QUIRKY_CLI_COMMAND = hostLauncher
    return hostLauncher
  }
  // Why: dev mode needs the launcher PATH override so `quirky` resolves to the dev build instead of the production binary at /usr/local/bin/quirky.
  if (!opts.isPackaged) {
    const devCliBin = join(opts.userDataPath, 'cli', 'bin')
    env.QUIRKY_CLI_BIN_DIR = devCliBin
    const inheritedPath = readInheritedPath(env)
    // Why: an empty PATH segment resolves as `.` in some shells (commands run from cwd); avoid a trailing delimiter.
    env.PATH = inheritedPath ? `${devCliBin}${delimiter}${inheritedPath}` : devCliBin
    return join(devCliBin, DEV_COMMAND_NAME)
  } else if (opts.resourcesPath && platform === 'darwin') {
    // Why: global CLI registration is optional, but agents in Quirky-managed PTYs must always reach this app's bundled CLI.
    const bundledCliBin = join(opts.resourcesPath, 'bin')
    env.QUIRKY_CLI_BIN_DIR = bundledCliBin
    const inheritedPath = readInheritedPath(env)
    env.PATH = inheritedPath ? `${bundledCliBin}${delimiter}${inheritedPath}` : bundledCliBin
    return getBundledLauncherPath(platform, opts.resourcesPath)
  }
  return null
}
