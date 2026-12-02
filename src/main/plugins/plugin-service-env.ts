import { matchServiceEnvNames } from '../../shared/plugins/plugin-service-manifest'
import { WORKER_ENV_ALLOWLIST } from './plugin-worker-env'

export type PluginServiceEnvInput = {
  loginShellEnv: Readonly<Record<string, string | undefined>>
  secrets: Readonly<Record<string, string>>
  patterns: readonly string[]
  /** Set for `port: "auto"` services only. */
  port?: number
  token: string
  dataDir: string
}

/**
 * The only environment a plugin service sees: the worker allowlist, the names its manifest
 * declares (plugin secrets override the login shell), and the Quirky-provided variables.
 */
export function buildPluginServiceEnv(input: PluginServiceEnvInput): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of WORKER_ENV_ALLOWLIST) {
    const value = input.loginShellEnv[key]
    if (value !== undefined) {
      env[key] = value
    }
  }
  for (const name of matchServiceEnvNames(input.patterns, input.loginShellEnv)) {
    const value = input.loginShellEnv[name]
    if (value !== undefined) {
      env[name] = value
    }
  }
  for (const name of matchServiceEnvNames(input.patterns, input.secrets)) {
    const value = input.secrets[name]
    if (value !== undefined) {
      env[name] = value
    }
  }
  delete env.ELECTRON_RUN_AS_NODE
  env.QUIRKY_SERVICE_TOKEN = input.token
  env.QUIRKY_PLUGIN_DATA_DIR = input.dataDir
  if (input.port !== undefined) {
    env.PORT = String(input.port)
  }
  return env
}
