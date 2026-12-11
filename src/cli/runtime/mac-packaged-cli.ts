import { accessSync, constants } from 'node:fs'
import { RuntimeClientError } from './types'

export const PACKAGED_MAC_APP_EXECUTABLE_ENV = 'QUIRKY_PACKAGED_MAC_APP_EXECUTABLE'

/** Only the long-lived serve process needs the old executable's update and re-exec semantics. */
export function reenterMacElectronServe(argv: string[]): void {
  const executable = process.env[PACKAGED_MAC_APP_EXECUTABLE_ENV]
  if (process.platform !== 'darwin' || !executable || process.env.ELECTRON_RUN_AS_NODE === '1') {
    return
  }
  const cliEntry = process.argv[1]
  if (!process.execve || !cliEntry) {
    throw new RuntimeClientError('runtime_serve_failed', 'Cannot re-enter the packaged Quirky app.')
  }
  try {
    accessSync(executable, constants.X_OK)
    accessSync(cliEntry, constants.R_OK)
  } catch {
    throw new RuntimeClientError(
      'runtime_serve_failed',
      'The installed Quirky app is not ready to run.'
    )
  }
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  delete env[PACKAGED_MAC_APP_EXECUTABLE_ENV]
  process.execve(executable, [executable, cliEntry, ...argv], env)
}
