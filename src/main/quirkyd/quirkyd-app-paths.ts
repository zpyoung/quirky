/**
 * The path half of quirkyd's `AppEnvironment`: every `AppPathName` gets a real answer for
 * a Node host, or throws.
 *
 * Why not a catch-all: returning the data directory for names this host had not thought
 * about — `'exe'` above all — hands the caller a plausible string it then forks, installs
 * beside, or resolves resources against. The failure surfaces far from here, as a missing
 * file rather than a missing implementation.
 */
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import type { AppPathName } from '../../shared/app-environment'
import { isBunCompiledExecutable } from '../../shared/bun-compiled-executable'
import { resolveRuntimeHome } from '../../shared/runtime-home'

/** Empty is unset: a supervisor that exports `APPDATA=` has configured nothing. */
function env(name: string): string | null {
  const value = process.env[name]
  return value ? value : null
}

/** XDG-ish data root. `$QUIRKY_USER_DATA` wins so a smoke test can isolate state. */
export function resolveUserDataPath(): string {
  const explicit = env('QUIRKY_USER_DATA')
  if (explicit) {
    return explicit
  }
  const xdg = env('XDG_DATA_HOME')
  return xdg ? join(xdg, 'Quirky') : join(resolveRuntimeHome(), '.quirky')
}

/** Electron's `'appData'` definition, computed without Electron. */
function resolveAppDataPath(): string {
  if (process.platform === 'darwin') {
    return join(resolveRuntimeHome(), 'Library', 'Application Support')
  }
  if (process.platform === 'win32') {
    return env('APPDATA') ?? join(resolveRuntimeHome(), 'AppData', 'Roaming')
  }
  return env('XDG_CONFIG_HOME') ?? join(resolveRuntimeHome(), '.config')
}

/**
 * The directory quirkyd was launched from — the bundle root that `quirkyd.js` and the
 * children shipped beside it (the watcher entry, the agent-browser binary) live in.
 *
 * Why argv[1] and not cwd: cwd is wherever the operator or supervisor happened to be,
 * so resolving siblings against it finds them only by luck. Node resolves argv[1] to an
 * absolute path before we see it; `resolve` covers a caller-supplied relative one.
 * Node does not dereference a symlinked script in argv[1], so realpath does: the siblings
 * live beside the bundle, not beside the link.
 */
export function resolveQuirkydInstallRoot(scriptPath = process.argv[1]): string {
  if (isBunCompiledExecutable(scriptPath)) {
    return dirname(realpathSync(process.execPath))
  }
  if (!scriptPath) {
    throw new Error(
      'quirkyd_install_root_unavailable — process.argv[1] is unset, so this process has no ' +
        'bundle root to resolve sibling entry points against'
    )
  }
  const absolute = resolve(scriptPath)
  let script = absolute
  try {
    script = realpathSync(absolute)
  } catch {
    // A missing script still names its directory; the sibling lookups report what is absent.
  }
  return dirname(script)
}

export function resolveQuirkydPath(name: AppPathName): string {
  switch (name) {
    case 'userData':
      return resolveUserDataPath()
    case 'home':
      return resolveRuntimeHome()
    case 'temp':
      return tmpdir()
    case 'appData':
      return resolveAppDataPath()
    // Why inside userData rather than Electron's macOS ~/Library/Logs: a headless
    // deployment's whole state is one removable directory, and a service account
    // often has no Library tree to write into.
    case 'logs':
      return join(resolveUserDataPath(), 'logs')
    // The Node or Bun executable running this bundle, not its virtual entry.
    case 'exe':
      return process.execPath
    // The XDG user-dirs override, else the cross-platform default location.
    case 'downloads':
      return env('XDG_DOWNLOAD_DIR') ?? join(resolveRuntimeHome(), 'Downloads')
  }
}
