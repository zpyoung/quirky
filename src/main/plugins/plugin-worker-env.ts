/**
 * Scrubbed environment for plugin workers. Deliberately an allowlist — the
 * app's own environment can carry secrets (tokens exported in the user's
 * shell, CI credentials); plugins must not inherit it. This intentionally
 * diverges from the sidecar precedent, which spreads the full process.env.
 */
import { isBunCompiledExecutable } from '../../shared/bun-compiled-executable'

export const WORKER_ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'TMPDIR',
  'TEMP',
  'TMP'
] as const

export function buildPluginWorkerEnv(
  baseEnv: NodeJS.ProcessEnv = process.env
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of WORKER_ENV_ALLOWLIST) {
    const value = baseEnv[key]
    if (value !== undefined) {
      env[key] = value
    }
  }
  if (isBunCompiledExecutable()) {
    env.BUN_BE_BUN = '1'
  } else {
    env.ELECTRON_RUN_AS_NODE = '1'
  }
  return env
}
