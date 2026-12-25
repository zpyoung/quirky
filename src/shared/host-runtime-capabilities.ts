import { AGENT_CLI_UPDATE_RUNTIME_CAPABILITY } from './agent-cli-update'
import {
  MANAGED_RUNTIME_INSTALL_RUNTIME_CAPABILITY,
  MANAGED_RUNTIME_REMOVE_RUNTIME_CAPABILITY
} from './managed-runtime-install'
import { MERCURY_RUNTIME_CAPABILITY } from './mercury-runtime'
import { REMOTE_SERVER_UPDATE_CAPABILITY } from './remote-server-update'
import { MOBILE_PLUGIN_PANELS_CAPABILITY } from './mobile-runtime-capabilities'
import { TRACE_OBSERVATION_RUNTIME_CAPABILITY } from './trace-observation'
import { SSH_TARGET_MANAGEMENT_RUNTIME_CAPABILITY } from './ssh-target-management'

export const REMOTE_RUNTIME_SHARED_CONTROL_CAPABILITY = 'remote-runtime.shared-control.v1' as const
export const PLUGIN_CATALOG_V2_CAPABILITY = 'plugins.catalog.v2' as const
/** Hosts without it can't stream a plugin's resources, so clients keep their older read path. */
export const PLUGIN_LIVE_RESOURCES_CAPABILITY = 'plugins.live-resources.v1' as const
/** Hosts without it have no views that an agent proposed and the owner saved. */
export const PLUGIN_RESOURCE_VIEWS_CAPABILITY = 'plugins.resource-views.v1' as const
export const PLUGIN_RUNTIME_PANELS_CAPABILITY = 'plugins.runtime-panels.v1' as const
// Why conditional: only a desktop runtime holds the SSH registry managed servers are run from.
export const MANAGED_SERVER_RUNTIME_CAPABILITY = 'managedServer.v1' as const
// Why: clients offer "Resume automatic restores" only on hosts that can clear a recorded pause.
export const RUNTIME_AUTOMATIC_WORK_RUNTIME_CAPABILITY = 'runtime.automatic-work.v1' as const
// Hosts without this capability ignore a request's expectedRuntimeSource; the CLI's pre-send probe
// is then the only fence.
export const RUNTIME_SOURCE_FENCE_RUNTIME_CAPABILITY = 'runtime-source-fence.v1' as const

// The paired host itself: status, environments, control, updates and the servers it manages.
export const HOST_RUNTIME_CAPABILITIES = [
  'runtime.status.compat.v1',
  'runtime.environments.v1',
  REMOTE_RUNTIME_SHARED_CONTROL_CAPABILITY,
  PLUGIN_RUNTIME_PANELS_CAPABILITY,
  PLUGIN_CATALOG_V2_CAPABILITY,
  MOBILE_PLUGIN_PANELS_CAPABILITY,
  PLUGIN_LIVE_RESOURCES_CAPABILITY,
  PLUGIN_RESOURCE_VIEWS_CAPABILITY,
  RUNTIME_AUTOMATIC_WORK_RUNTIME_CAPABILITY,
  REMOTE_SERVER_UPDATE_CAPABILITY,
  MANAGED_RUNTIME_INSTALL_RUNTIME_CAPABILITY,
  MANAGED_RUNTIME_REMOVE_RUNTIME_CAPABILITY,
  MERCURY_RUNTIME_CAPABILITY,
  AGENT_CLI_UPDATE_RUNTIME_CAPABILITY,
  RUNTIME_SOURCE_FENCE_RUNTIME_CAPABILITY,
  SSH_TARGET_MANAGEMENT_RUNTIME_CAPABILITY,
  TRACE_OBSERVATION_RUNTIME_CAPABILITY
] as const
