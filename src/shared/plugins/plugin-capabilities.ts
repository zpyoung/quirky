import { chatScopes } from './chat-workflow'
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
  'sourceSnapshots:read',
  'liveResources:provide',
  'liveResources:read',
  'resourceViews:propose',
  'fileReferences:use',
  'captures:review',
  'projectActivity:read',
  'languageNavigation:read',
  'reviewNotes:add',
  'approvedRequirements:read',
  'workEvidence:read',
  'workspaceTabs:open',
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
  'search:contribute',
  'service',
  'browser:open',
  'shell:openExternal',
  'agentHarness:run',
  'chatView:appCode'
] as const

/** What the owner reads when approving a plugin that asks for one of these. */
export const workflowCapabilities = {
  'botItems:send':
    'Send work to explicitly authorized bots, start bot chats and check the status of items created by this plugin',
  'projectAlerts:send':
    'Display project notifications on this desktop and paired devices with access to the project',
  'editorLocation:read':
    'Receive the active file’s relative path, and the line or lines you selected, when you run an editor command in an approved local project',
  'toolSource:read':
    'Identify the agent, session, workspace, branch and commit that called a tool in an approved project',
  'executionSnapshots:run':
    'Inspect workspaces and run bounded commands in isolated temporary snapshots for approved projects',
  'sourceSnapshots:read':
    'Read source files, without changing or running them, in approved projects. Files that look like secrets, ignored files and build output are left out',
  'liveResources:provide':
    'Share the live data it declares with the plugins it names, in projects both can use',
  'liveResources:read':
    'Read live data shared by the plugins it names, in projects both can use, without changing it',
  'resourceViews:propose':
    'Ask you to review read-only views that an agent composes from live data this plugin can read. A view is saved only if you approve it, and is never code',
  'fileReferences:use':
    'Keep and open references to files and folders in approved projects, and to others you choose. The plugin learns whether one moved or changed, but never its contents or where it is on this Mac',
  'captures:review':
    'Review what you choose to save from the browser, a chat, a terminal, an artifact or another plugin. It receives only that selection, and nothing is saved until you confirm',
  'projectActivity:read':
    'See which agents are open and which decisions wait for you in approved projects, and show them in Quirky when you choose one. It never answers them',
  'languageNavigation:read':
    'Look up definitions, references, implementations and type errors in approved projects, without changing or running their code',
  'reviewNotes:add':
    'Add review notes to workspaces of approved projects when you choose one, and check whether you kept or sent them. It can’t read, change or send your notes',
  'approvedRequirements:read':
    'Read the requirements you approved for objectives in approved projects. They can contain the whole brief or plan you gave. It also sees what independent reviews said about them, but not their evidence. It never sees a proposal you haven’t approved, and can’t change or approve anything',
  'workEvidence:read':
    'Read what became of the work in every chat of approved projects: which checks passed, the pull requests, how each attempt ended and, where you allow it in Observe, cost and activity. It gets no messages, prompts, commands or file names',
  'workspaceTabs:open':
    'Find and open files and pages, and start blank terminals, in the workspaces of approved projects when you ask. It can’t close tabs or run commands',
  'agentUsage:read': 'Read session usage and cost metrics for approved projects',
  'loopHistory:read':
    'Read what loops did, how they ended, which agent and model they used and what they cost in approved projects, including loops that ran earlier',
  'workspaces:manage':
    'Create, inspect, read/write scoped files, and remove owned workspaces in approved projects',
  'sessions:manage':
    'Launch, list, message, title, inspect, and stop agent sessions within approved project workspaces',
  'executionLeases:own':
    'Acquire host-enforced workspace boundary and worker-limit execution leases in approved projects',
  'ownerApprovals:request':
    'Submit owner approval and decision requests with desktop and paired phone delivery in approved projects',
  'pullRequests:read': 'Read pull requests, branch heads and commit ancestry in approved projects',
  'requests:verify': 'Verify the current grant of a plugin requesting an action',
  'requests:send':
    'Send declared requests, including changes, to approved plugins in shared projects',
  'projects:read':
    'Read identities and workspace membership for explicitly granted projects and folders',
  'profile:own':
    'Use persistent private data shared by approved installations and development links of this plugin',
  'records:own': 'Read and write private project records',
  'jobs:own': 'Schedule background work on this host',
  'agents:read':
    'Read completed sessions and inspect this plugin’s sessions in the approved project',
  'agents:launch': 'Start agent reviews in the approved project. Provider charges may apply.',
  'agents:message': 'Send instructions to agent sessions started by this plugin',
  'plugins:call': 'Call approved read-only exports of other plugins'
}

/** The other kinds an API 2 plugin can ask for. */
export const hostCapabilities: ReadonlySet<string> = new Set<
  (typeof PLUGIN_CAPABILITY_KINDS)[number]
>([
  'events:subscribe',
  'panel:invoke',
  'sidebar:contribute',
  'search:contribute',
  'storage',
  'secrets',
  'service',
  'shell:openExternal'
])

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
  'search:contribute':
    'Receive what you type in the command palette and show matching items from approved projects there',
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
