import { mkdirSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { ELECTRON_NO_SANDBOX_REQUEST_ENV } from '../../shared/electron-no-sandbox-request'
import { needsElectronNoSandbox } from './electron-sandbox-switch'
import { serverOnlyServeMessage } from './serve-app-launcher'
import {
  PACKAGED_APP_ROOT_NAME,
  SERVE_SUPERVISOR_APP_ROOT_ENV
} from './serve-supervisor-relocation'
import { RuntimeClientError } from './types'
import { PACKAGED_MAC_APP_EXECUTABLE_ENV } from './mac-packaged-cli'

/** Which Quirky app `quirky` runs, from where, and with what environment. */

export function getExecutableAppArgs(executable: string): string[] {
  const args = process.env.QUIRKY_APP_EXECUTABLE_NEEDS_APP_ROOT === '1' ? [resolveAppRoot()] : []
  if (needsElectronNoSandbox(executable)) {
    args.push('--no-sandbox')
  }
  return args
}

export function resolveAppRoot(): string {
  // Why: dev-mode resource resolution in the Electron child may consult
  // process.cwd(). Pin it to the app root so `quirky serve` behaves the same
  // regardless of the shell directory it was launched from. A supervisor re-run from its copy
  // outside the app must still start the app's own files.
  return process.env[SERVE_SUPERVISOR_APP_ROOT_ENV] || resolve(__dirname, '../../..')
}

/** Packaged apps run from the profile: reinstalling deletes the bundle cwd, and Node workers then fail with uv_cwd. */
export function resolveAppChildCwd(userDataPath: string): string {
  const appRoot = resolveAppRoot()
  // dev keeps the app root because its resource resolution may consult process.cwd()
  if (basename(appRoot) !== PACKAGED_APP_ROOT_NAME) {
    return appRoot
  }
  try {
    // a first serve on a fresh host can precede Electron creating the profile
    mkdirSync(userDataPath, { recursive: true, mode: 0o700 })
    return userDataPath
  } catch {
    return appRoot
  }
}

export function resolveForegroundQuirkyExecutable(): string {
  const overrideExecutable = process.env.QUIRKY_APP_EXECUTABLE
  if (typeof overrideExecutable === 'string' && overrideExecutable.trim().length > 0) {
    return overrideExecutable
  }
  const packagedMacExecutable = process.env[PACKAGED_MAC_APP_EXECUTABLE_ENV]
  if (packagedMacExecutable) {
    return packagedMacExecutable
  }
  if (process.env.ELECTRON_RUN_AS_NODE === '1') {
    return process.execPath
  }
  throw new RuntimeClientError('runtime_serve_failed', serverOnlyServeMessage(process.platform))
}

export function stripElectronRunAsNode(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env }
  delete next.ELECTRON_RUN_AS_NODE
  delete next[PACKAGED_MAC_APP_EXECUTABLE_ENV]
  // Why: the request is applied as a switch; the server's terminals must not inherit it.
  delete next[ELECTRON_NO_SANDBOX_REQUEST_ENV]
  // Why: only the relocated supervisor itself may resolve its app root this way.
  delete next[SERVE_SUPERVISOR_APP_ROOT_ENV]
  return next
}
