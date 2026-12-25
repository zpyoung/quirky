import { chatScopes } from './chat-workflow'
import { workflowCapabilities } from './plugin-workflows'
import { z } from 'zod'

/**
 * Plugin capability model v0. The manifest declares capabilities, the user
 * consents against a fingerprint covering capabilities and worker trust, and the
 * host enforces at every plugin-callable boundary (panel bridge + worker host
 * API). Electron-free: shared by desktop main, headless serve, the relay
 * conformance path, and tests.
 *
 * v0 is a closed set of unscoped kinds so a typo (or a capability from a newer
 * Quirky) fails manifest validation instead of silently granting nothing.
 * Scoped kinds (net:fetch hosts, process:exec globs) arrive in later phases.
 */

export const PLUGIN_CAPABILITY_KINDS = [
  'chat:context',
  'chat:render',
  'chat:effects',
  'projects:read',
  'pullRequests:read',
  'botItems:send',
  'projectAlerts:send',
  'toolSource:read',
  'editorLocation:read',
  'executionSnapshots:run',
  'agentUsage:read',
  'loopHistory:read',
  'workspaces:manage',
  'sessions:manage',
  'executionLeases:own',
  'ownerApprovals:request',
  'profile:own',
  'records:own',
  'jobs:own',
  'agents:read',
  'agents:message',
  'agents:launch',
  'plugins:call',
  'requests:send',
  'requests:verify',
  'workspace:read',
  'project:visibility',
  'terminal:send',
  'notifications:show',
  'storage',
  'secrets',
  'events:subscribe',
  'settings:own',
  'panel:invoke',
  'sidebar:contribute',
  'service',
  'browser:open',
  'shell:openExternal',
  'agentHarness:run',
  'chatView:appCode'
] as const

export type PluginCapabilityKind = (typeof PLUGIN_CAPABILITY_KINDS)[number]

// Strict object (not a bare enum) so scoped fields can be added per-kind later
// without changing the manifest shape.
export const pluginCapabilitySchema = z.object({ kind: z.enum(PLUGIN_CAPABILITY_KINDS) }).strict()

export type PluginCapability = z.infer<typeof pluginCapabilitySchema>

/** Plain-language consent copy per capability. Shown verbatim in the install
 *  preview / consent dialog; keep each line honest about what is enforced. */
export const PLUGIN_CAPABILITY_DESCRIPTIONS: Record<PluginCapabilityKind, string> = {
  ...chatScopes,
  ...workflowCapabilities,
  'workspace:read': 'Read the name, branch, and terminal list of your focused worktree',
  'project:visibility': 'Hide or show projects on this host',
  'terminal:send': 'Type text into a terminal you can see (always a specific terminal)',
  'notifications:show': 'Show desktop notifications labeled with the plugin name',
  storage: "Store data in the plugin's own storage folder",
  secrets: "Store and read secrets in the plugin's own encrypted vault",
  'events:subscribe':
    'Get notified when worktrees are created or removed and when agent status changes',
  'settings:own': "Read and change the plugin's own settings",
  'panel:invoke':
    "Let the plugin's panels run its own commands, open its panels, and receive its updates",
  'sidebar:contribute':
    "Show resources for approved projects in the sidebar and open the plugin's panel when you select a linked workspace",
  service: 'Run its declared background programs on your computer and talk to them',
  'browser:open': 'Open web pages in browser tabs in Quirky',
  'shell:openExternal': 'Open links in your default browser or other apps',
  'agentHarness:run': 'Add a chat agent that runs a program on this host, once you approve it',
  'chatView:appCode': 'Add a chat view that runs as app code with full access, once you approve it'
}

/**
 * Canonical serialization of a capability set. Order- and duplicate-
 * insensitive so consent is stable across manifest reformatting;
 * key-sorted so future scoped fields cannot produce two encodings of the
 * same grant.
 */
export function canonicalizeCapabilitySet(capabilities: readonly PluginCapability[]): string {
  const encoded = capabilities.map((capability) =>
    JSON.stringify(
      Object.fromEntries(Object.entries(capability).sort(([a], [b]) => a.localeCompare(b)))
    )
  )
  return JSON.stringify([...new Set(encoded)].sort())
}

export function capabilityKinds(capabilities: readonly PluginCapability[]): PluginCapabilityKind[] {
  return [...new Set(capabilities.map((capability) => capability.kind))]
}
