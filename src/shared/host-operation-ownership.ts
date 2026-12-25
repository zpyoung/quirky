import { heimdallHostOperationOwnership } from './fork-heimdall/heimdall-host-operation-ownership'
import { loopsHostOperationOwnership } from './fork-loops/loops-host-operation-ownership'

/**
 * Who decides where an operation runs.
 * - `host`: the host that owns the resource (a workspace, terminal, session or account).
 * - `credential`: forge APIs. A runtime-owned repo goes to its owner runtime; a local or SSH repo
 *   uses this desktop's credentials. Never chosen by focus.
 * - `client`: an effect on this client (reveal, open in editor); never sent to a host.
 * - `stream`: a subscription that lives on the host owning the subscribed resource.
 * - `scope-picked`: row-less work whose host comes from an explicit picker, never from focus.
 */
export type HostOperationOwnership = 'host' | 'credential' | 'client' | 'stream' | 'scope-picked'

/** By runtime RPC namespace; client effects by their preload API name. */
export const HOST_OPERATION_OWNERSHIP = {
  accounts: 'host',
  agent: 'host',
  agentCliUpdate: 'host',
  agentHooks: 'host',
  agentMention: 'host',
  agentSession: 'host',
  agentSessionAttachment: 'host',
  agentTeams: 'host',
  aiVault: 'host',
  artifacts: 'host',
  ask: 'host',
  automation: 'host',
  avatar: 'host',
  avatarAgent: 'host',
  avatarInbox: 'host',
  bots: 'host',
  browser: 'host',
  clipboard: 'host',
  computer: 'host',
  desktop: 'host',
  desktopBrowserBridge: 'host',
  diagnostics: 'host',
  emulator: 'host',
  events: 'host',
  files: 'host',
  folderWorkspace: 'host',
  git: 'host',
  github: 'credential',
  gitlab: 'credential',
  host: 'host',
  hostedReview: 'credential',
  issues: 'host',
  jira: 'scope-picked',
  layout: 'host',
  ledger: 'host',
  linear: 'scope-picked',
  managedRuntime: 'host',
  managedServer: 'host',
  markdown: 'host',
  mcpServers: 'host',
  mercuryChanges: 'host',
  mercuryLearning: 'host',
  mercuryMigration: 'host',
  mercuryProfiles: 'host',
  mercurySpend: 'host',
  mobileRelay: 'host',
  mobileWeb: 'host',
  nativeChat: 'host',
  needsYou: 'host',
  network: 'host',
  notifications: 'host',
  quirkyd: 'host',
  orchestration: 'host',
  pairing: 'host',
  pipeline: 'host',
  plugins: 'host',
  preflight: 'host',
  project: 'host',
  projectGroup: 'host',
  projectHostSetup: 'host',
  reference: 'host',
  repo: 'host',
  runtime: 'host',
  session: 'host',
  settings: 'scope-picked',
  shell: 'client',
  sidebarInputs: 'host',
  sidebarSession: 'host',
  skills: 'host',
  speech: 'host',
  ssh: 'host',
  stats: 'host',
  status: 'host',
  terminal: 'host',
  terminalDaemon: 'host',
  traceObservation: 'host',
  trajectoryStore: 'host',
  ui: 'host',
  unsavedText: 'host',
  updater: 'host',
  workspaceCleanup: 'host',
  workspacePorts: 'host',
  workspaceView: 'host',
  worktree: 'host',
  worktreeTag: 'host'
} as const satisfies Record<string, HostOperationOwnership>

/** Method overrides: scope-picked forge reads, streams without a subscription name, and a client's report to its host. */
const HOST_OPERATION_METHOD_OWNERSHIP = {
  'client.reportFocus': 'host',
  'desktopBrowserBridge.attach': 'stream',
  'github.project.listAccessible': 'scope-picked',
  'github.project.listViews': 'scope-picked',
  'github.project.resolveRef': 'scope-picked',
  'github.project.viewTable': 'scope-picked'
} as const satisfies Record<string, HostOperationOwnership>

const OWNERSHIP_BY_METHOD: ReadonlyMap<string, HostOperationOwnership> = new Map(
  Object.entries(HOST_OPERATION_METHOD_OWNERSHIP)
)
const OWNERSHIP_BY_NAMESPACE: ReadonlyMap<string, HostOperationOwnership> = new Map(
  Object.entries(HOST_OPERATION_OWNERSHIP)
)
const STREAM_METHOD = /^(un)?(subscribe|watch)/i

/** Null for a namespace nobody classified, so callers fail closed. */
export function getHostOperationOwnership(method: string): HostOperationOwnership | null {
  const heimdallOwnership = heimdallHostOperationOwnership(method)
  if (heimdallOwnership) {
    return heimdallOwnership
  }
  const loopsOwnership = loopsHostOperationOwnership(method)
  if (loopsOwnership) {
    return loopsOwnership
  }
  const ownership =
    OWNERSHIP_BY_METHOD.get(method) ??
    OWNERSHIP_BY_NAMESPACE.get(method.slice(0, method.indexOf('.')))
  if (!ownership || !method.includes('.')) {
    return null
  }
  const leaf = method.slice(method.lastIndexOf('.') + 1)
  return ownership !== 'client' && STREAM_METHOD.test(leaf) ? 'stream' : ownership
}
