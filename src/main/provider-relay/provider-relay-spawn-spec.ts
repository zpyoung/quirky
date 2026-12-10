import { getAppEnvironment } from '../../shared/app-environment'
import { getDaemonEntryPath } from '../daemon/daemon-launch-paths'
import type { ProviderRelaySpawnSpec } from '../daemon/daemon-provider-relay-protocol'
import {
  resolveProviderChildEnv,
  type ProviderProcessLaunch
} from '../provider-process/provider-process-launch'

export function providerRelaySpawnSpec(
  launch: ProviderProcessLaunch,
  inheritedEnv = process.env
): ProviderRelaySpawnSpec {
  const resolved = resolveProviderChildEnv(launch, inheritedEnv)
  const env: Record<string, string> = {}
  for (const key in resolved) {
    const value = resolved[key]
    if (value !== undefined) {
      env[key] = value
    }
  }
  return {
    command: launch.command,
    args: launch.args,
    cwd: launch.cwd ?? process.cwd(),
    env,
    appVersion: getAppEnvironment().getVersion(),
    entryPath: getDaemonEntryPath()
  }
}
