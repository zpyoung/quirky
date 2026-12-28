import type { CaptureOffer, CaptureWindowTarget } from '../../shared/plugins/capture-draft'
import type { LoopDraftWindowTarget } from '../../shared/plugins/loop-draft-window-target'
import type { ProjectActivityWindowTarget } from '../../shared/plugins/project-activity'
import type { PluginSlot } from '../../shared/plugins/plugin-manifest'
import type {
  PluginManageRequest,
  PluginManageResult
} from '../../shared/rpc-contract/plugins-params'
import type {
  PluginPanelActionOutcome,
  PluginPanelEntry
} from '../../shared/plugins/plugin-panel-bridge'
import type { PluginConsentSnapshot } from '../../shared/global-settings-types'
import type { PluginConsentRequest } from '../../shared/plugins/plugin-consent-request'
import type {
  PluginApprovalDecision,
  PluginApprovalOutcome,
  PluginApprovalRow
} from '../../shared/plugins/plugin-approval'
import type {
  PluginChatViewListEntry,
  PluginChatViewMount
} from '../../shared/plugins/plugin-chat-view'
import type {
  PluginAgentChatTarget,
  RunningPluginAgentChat
} from '../../shared/plugins/plugin-agent-running-chat'
import type { PluginLanguagePackRegistration } from '../../shared/plugins/plugin-language-pack-artifact'
import type { CitedDiffTarget } from '../../shared/plugins/source-citations'
import type { PluginPanelPush } from '../../shared/plugins/plugin-panel-push'
import type { PluginChangeEvent } from '../../shared/plugins/plugin-change-event'
import type { PluginManifest, PluginPanelContribution } from '../../shared/plugins/plugin-manifest'
import type { PluginMarketplaceGitSource } from '../../shared/plugins/plugin-marketplace'

/** Panel contribution as surfaced by the main-process plugin service. */
export type PluginHostPanel = {
  badge?: PluginPanelContribution['badge']
  dock?: true
  id: string
  title: string
  /** Lucide icon name declared in the plugin manifest. */
  icon?: string
  tabKey: `plugin:${string}`
  /** Absent means 'sidebar'. */
  location?: 'sidebar' | 'main' | 'page'
}

export type PluginHostServiceState = 'stopped' | 'starting' | 'running' | 'restarting' | 'failed'

/** Live view of one background service a plugin declares. */
export type PluginHostService = {
  id: string
  command: string
  args: string[]
  resolvedCommand: string | null
  env: { name: string; source: 'shell' | 'secret' | 'unset'; pattern: string }[]
  state: PluginHostServiceState
  consecutiveFailures: number
  nextRetryAt: number | null
  lastError: string | null
  stderrTail: string[]
}

/** `pending` = awaiting (re-)consent; `idle` = enabled, worker not running
 *  (lazy); `restarting` = waiting for supervised backoff; `errored` = crashed past the restart budget or failed to start;
 *  `invalid` = unreadable manifest. */
export type PluginHostStatus =
  | 'running'
  | 'restarting'
  | 'idle'
  | 'pending'
  | 'disabled'
  | 'errored'
  | 'invalid'

/** Wire shape of plugins:list — must stay assignable from the main-process
 *  projection in src/main/plugins/plugin-list-projection.ts. */
export type PluginHostListEntry = {
  pluginKey: string
  consentFingerprint: string | null
  /** Absent on a host that predates consent snapshots. */
  consentSnapshot?: PluginConsentSnapshot | null
  name: string
  version: string
  publisher: string
  description?: string
  status: PluginHostStatus
  needsReconsent: boolean
  error?: string
  pluginApi?: 1 | 2
  isDev: boolean
  developmentFolder?: string
  slots?: PluginSlot[]
  /** Only where this window can offer the plugin something to save. */
  captureReview?: {
    panel: string
    title: string
    translations?: PluginSlot['translations']
    recordsFrom: string[]
  }
  projectScopes?: string[]
  /** Absent on a host that predates owner-chosen project grants. */
  needsProjectGrants?: boolean
  /** `autoGrantFuture` absent on a host that predates automatic future grants. */
  projectAccess?: { fixed: boolean; autoGrantFuture?: boolean }
  projectId?: string
  tracking?: { url: string; branch: string; publicKey: string; paused: boolean; commit: string }
  revision?: string
  generation?: string
  previousRevision?: string
  paused?: boolean
  failedRevision?: string
  reloadError?: string
  official: boolean
  bundled: boolean
  capabilities: { kind: string; description: string }[]
  panels: PluginHostPanel[]
  /** Absent on a host that predates plugin services. */
  services?: PluginHostService[]
  commands: {
    id: string
    title: string
    context: 'global' | 'worktree'
    handler:
      | { type: 'built-in'; action: string }
      | { type: 'worker' }
      | {
          type: 'panel'
          panelId: string
          selection?: 'project' | 'editor' | 'editorRange'
          presentation?: 'dialog'
        }
    keybindings: { key: string; when: 'global' | 'worktree' }[]
  }[]
  hasWorker: boolean
  vmRecipes?: {
    id: string
    name: string
    description?: string
    commands: {
      phase: 'create' | 'suspend' | 'resume' | 'destroy'
      command: string
    }[]
  }[]
  restarts: number
  source?: {
    kind: 'local-path' | 'git' | 'marketplace' | 'bundled'
    reference: string
    resolvedCommit: string | null
    contentHash: string
    marketplace?: { reference: string; resolvedCommit: string }
  }
}

export type PluginHostProjectChoice = {
  key: string
  kind: 'project' | 'folder'
  name: string
}

export type PluginHostLogLine = {
  ts: number
  level: 'info' | 'warn' | 'error'
  line: string
}

export type PluginHostInstallSource =
  | { kind: 'local-path'; path: string }
  | { kind: 'git'; url: string; ref: string }

export type PluginHostInstallResult =
  | {
      ok: true
      pluginKey: string
      version: string
      contentHash: string
      consentFingerprint: string
      resolvedCommit: string | null
    }
  | { ok: false; error: string }

export type PluginMarketplaceHostSourceState = {
  id: string
  source: PluginMarketplaceGitSource
  addedAt: number
  marketplace: {
    name: string
    owner: string
    resolvedCommit: string
    fetchedAt: number
  } | null
  stale: boolean
  official: boolean
  error?: string
}

export type PluginMarketplaceHostListing = {
  marketplaceSourceId: string
  marketplaceName: string
  marketplaceOwner: string
  marketplaceCommit: string
  pluginKey: string
  source: PluginMarketplaceGitSource
  description?: string
  categories: string[]
  official: boolean
  bundled: boolean
}

export type PluginMarketplaceHostInstallPreview = {
  marketplaceSourceId: string
  marketplaceName: string
  marketplaceOwner: string
  marketplaceCommit: string
  pluginKey: string
  source: PluginMarketplaceGitSource
  resolvedCommit: string
  contentHash: string
  consentFingerprint: string
  manifest: PluginManifest
  official: boolean
  bundled: boolean
}

export type PluginsApi = {
  list: () => Promise<PluginHostListEntry[]>
  listLanguagePacks: () => Promise<PluginLanguagePackRegistration[]>
  /** Records the consent-dialog answer; approval is keyed to the plugin's
   *  current capability and trusted-worker fingerprint. */
  consent: (args: PluginConsentRequest) => Promise<PluginHostListEntry[]>
  /** Every declared agent and chat view of the enabled plugins, with where its approval stands. */
  approvals: () => Promise<PluginApprovalRow[]>
  /** Approves or declines one of them; rejects when it changed since it was reviewed. */
  decideApproval: (
    decision: PluginApprovalDecision & { stopRunning?: boolean }
  ) => Promise<PluginApprovalOutcome>
  /** The chats a change to these agents would cut off mid-turn. Without `stopRunning`, such a
   *  change rejects with `plugin_agent_busy`. */
  runningAgentChats: (target: PluginAgentChatTarget) => Promise<RunningPluginAgentChat[]>
  /** The chat views this computer's plugins declare; empty while Chat is off or in recovery. */
  chatViews: () => Promise<PluginChatViewListEntry[]>
  /** Whether plugin recovery mode is why `chatViews` lists none; absent reads as false. */
  chatViewsInRecovery?: () => Promise<boolean>
  onChatViewsChanged: (callback: () => void) => () => void
  /** Every plugin view this window has mounted, replacing what it reported before. */
  setMountedChatViews: (mounted: PluginChatViewMount[]) => Promise<void>
  /** Turns a view back on after a freeze or a lost window turned it off. */
  turnOnChatView: (viewKey: string) => Promise<void>
  setEnabled: (args: {
    pluginKey: string
    enabled: boolean
    stopRunning?: boolean
  }) => Promise<PluginHostListEntry[]>
  /** Returns the panel's CSP-wrapped HTML, or null when the plugin or
   *  panel is missing/disabled. Rendered only inside a sandboxed iframe. */
  readPanelEntry: (args: { pluginKey: string; panelId: string }) => Promise<PluginPanelEntry | null>
  invokeCommand: (args: {
    pluginKey: string
    commandId: string
    args?: unknown
  }) => Promise<unknown>
  /** Relays a sandboxed panel's bridge request to main, which enforces the
   *  plugin's consented capabilities before executing. */
  panelAction: (args: {
    sessionToken: string
    action: string
    params?: unknown
  }) => Promise<PluginPanelActionOutcome>
  install: (source: PluginHostInstallSource) => Promise<PluginHostInstallResult>
  listMarketplaces: () => Promise<PluginMarketplaceHostSourceState[]>
  addMarketplace: (source: PluginMarketplaceGitSource) => Promise<PluginMarketplaceHostSourceState>
  removeMarketplace: (args: { sourceId: string }) => Promise<PluginMarketplaceHostSourceState[]>
  refreshMarketplaces: (args?: { sourceId?: string }) => Promise<PluginMarketplaceHostSourceState[]>
  listMarketplacePlugins: () => Promise<PluginMarketplaceHostListing[]>
  previewMarketplacePlugin: (args: {
    marketplaceSourceId: string
    pluginKey: string
  }) => Promise<PluginMarketplaceHostInstallPreview>
  installMarketplacePlugin: (
    preview: Pick<
      PluginMarketplaceHostInstallPreview,
      'marketplaceSourceId' | 'marketplaceCommit' | 'pluginKey' | 'resolvedCommit'
    >
  ) => Promise<PluginHostInstallResult>
  previewMarketplaceUpdate: (args: {
    pluginKey: string
  }) => Promise<PluginMarketplaceHostInstallPreview>
  rollbackMarketplacePlugin: (args: { pluginKey: string }) => Promise<PluginHostInstallResult>
  remove: (args: { pluginKey: string; stopRunning?: boolean }) => Promise<PluginHostListEntry[]>
  /** Owner-only, desktop only: absent in clients that cannot set grants. */
  listProjectChoices?: () => Promise<PluginHostProjectChoice[]>
  grantProjects?: (args: {
    pluginKey: string
    projectKeys: string[]
    autoGrantFuture?: boolean
  }) => Promise<PluginHostListEntry[]>
  getLogs: (args: { pluginKey: string }) => Promise<PluginHostLogLine[]>
  /** Re-discovers after settings edits (feature flag, dev paths). */
  manage?: (input: PluginManageRequest) => Promise<PluginManageResult>
  refresh: () => Promise<PluginHostListEntry[]>
  /** Opens an http, https or file link through the panel's own session (host consent applies). */
  openLink: (sessionToken: string, href: string) => Promise<PluginPanelActionOutcome>
  /** Restarts one service at once, keeping its backoff count. */
  restartService: (pluginKey: string, serviceId: string) => Promise<PluginHostListEntry[]>
  /** Stores a secret for a service env name, then restarts that plugin's services. */
  setSecret: (pluginKey: string, name: string, value: string) => Promise<PluginHostListEntry[]>
  /** Fires for every host-to-panel push (service events, service status, publish). */
  onPanelPush: (callback: (push: PluginPanelPush) => void) => () => void
  /** Fires when a plugin asks the host to focus or open one of its own panels. */
  onOpenPanel: (callback: (event: { pluginKey: string; panelId: string }) => void) => () => void
  /** Fires when the owner opens a saved folder. It selects the folder in its workspace's explorer. */
  onRevealFolder?: (callback: (event: { worktreeId: string; path: string }) => void) => () => void
  /** Hands the plugin what the user picked here. Its review names the draft by the returned id. */
  offerCapture?: (args: {
    pluginKey: string
    offer: CaptureOffer
  }) => Promise<{ captureId: string }>
  /** The same for a record the user picked in another plugin's panel. */
  offerPanelCapture?: (args: {
    pluginKey: string
    sessionToken: string
    offer: unknown
  }) => Promise<{ captureId: string }>
  /** Opens one granted-project session in this window for a mounted panel, on the user's click. */
  openPanelAgentSession?: (args: {
    pluginKey: string
    sessionToken: string
    projectKey: string
    sessionId: string
  }) => Promise<boolean>
  discardCapture?: (captureId: string) => Promise<void>
  /** Fires when the owner opens a saved chat or a saved record of a plugin. */
  onOpenCaptureSource?: (callback: (target: CaptureWindowTarget) => void) => () => void
  /** Fires when the owner opens a session or a pending decision that a plugin listed. */
  onOpenProjectActivity?: (callback: (target: ProjectActivityWindowTarget) => void) => () => void
  /** Fires when the owner sends a loop that a plugin filled in to New loop. */
  onOpenLoopDraft?: (callback: (target: LoopDraftWindowTarget) => void) => () => void
  /** Fires when the owner opens a cited place that only a diff can show. */
  onOpenCitedDiff?: (callback: (target: CitedDiffTarget) => void) => () => void
  /** Fires with the fresh service projection whenever a plugin's services change. */
  onServicesChanged: (
    callback: (event: { pluginKey: string; services: PluginHostService[] }) => void
  ) => () => void
  /** Fires whenever installed plugins, worker states, panels, or content packs change. */
  onChanged: (callback: (event: PluginChangeEvent) => void) => () => void
}
