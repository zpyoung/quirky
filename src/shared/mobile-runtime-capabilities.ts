import { DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY } from './delegated-mobile-device-contract'

// Hosts without this capability have no notifications.registerPush RPC.
export const NOTIFICATIONS_REMOTE_PUSH_RUNTIME_CAPABILITY = 'notifications.remote-push.v1' as const
export const MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY = 'mobile.project-admission.v1' as const
export const MOBILE_MCP_SERVERS_RUNTIME_CAPABILITY = 'mobile.mcp-servers.v1' as const
export const MOBILE_PLUGIN_PANELS_CAPABILITY = 'plugins.mobile-panels.v1' as const
export const MOBILE_HOST_UPDATES_RUNTIME_CAPABILITY = 'mobile.host-updates.v1' as const
export const MOBILE_HOST_UPDATES_ALLOWED_RUNTIME_CAPABILITY =
  'mobile.host-updates-allowed.v1' as const
export const MOBILE_ISSUES_RUNTIME_CAPABILITY = 'mobile.issues.v1' as const

export const MOBILE_RUNTIME_CAPABILITIES = [
  'mobile.tasks.v1',
  MOBILE_ISSUES_RUNTIME_CAPABILITY,
  MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY,
  MOBILE_MCP_SERVERS_RUNTIME_CAPABILITY,
  MOBILE_HOST_UPDATES_RUNTIME_CAPABILITY,
  MOBILE_HOST_UPDATES_ALLOWED_RUNTIME_CAPABILITY,
  NOTIFICATIONS_REMOTE_PUSH_RUNTIME_CAPABILITY,
  DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY
] as const
