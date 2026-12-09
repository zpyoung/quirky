import { listEnvironments } from '../../shared/runtime-environment-store'
import { getQuirkydSshDeployment } from '../../shared/runtime-environments'
import type { QuirkyUninstallHostEntry } from '../../shared/uninstall/quirky-uninstall-types'
import { callRuntimeEnvironment } from '../ipc/runtime-environments/runtime-environment-transport-routing'
import { getRuntimeEnvironmentStatus } from '../ipc/runtime-environments/runtime-environment-status-probe'

const STATUS_PROBE_TIMEOUT_MS = 4_000
// the host removes every agent's hooks before it answers
const REMOVE_TIMEOUT_MS = 60_000

/** SSH hosts running a server Quirky deployed; that server installs agent hooks on the host. */
export async function listQuirkyUninstallSshHosts(
  userDataPath: string
): Promise<QuirkyUninstallHostEntry[]> {
  const environments = listEnvironments(userDataPath).filter((environment) =>
    getQuirkydSshDeployment(environment)
  )
  return Promise.all(
    environments.map(async (environment) => {
      const connected = await getRuntimeEnvironmentStatus(
        userDataPath,
        environment.id,
        STATUS_PROBE_TIMEOUT_MS,
        { observeOnly: true }
      )
        .then((response) => response.ok)
        .catch(() => false)
      return {
        hostId: environment.id,
        label: environment.name,
        connected,
        state: connected ? 'present' : 'needs-user',
        detail: connected ? null : 'Not connected.'
      } satisfies QuirkyUninstallHostEntry
    })
  )
}

/** Turning the host's setting off makes its server remove its managed hooks and stay off. */
export async function removeQuirkyUninstallSshHostHooks(
  userDataPath: string,
  hostId: string
): Promise<void> {
  const response = await callRuntimeEnvironment(
    userDataPath,
    hostId,
    'settings.update',
    { agentStatusHooksEnabled: false },
    REMOVE_TIMEOUT_MS
  )
  if (response.ok !== true) {
    throw new Error(response.error.message)
  }
}
