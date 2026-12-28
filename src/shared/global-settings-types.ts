import type { AvatarSettings } from './avatar/avatar-types'
import type { DelegationRoutingPreferences } from './delegation/delegation-model-routing'
import type { BrowserProfileScope } from './browser-profile-scope'
import type { GlobalSettingsBase } from './global-settings-base'
import type { ReviewRefreshFloorMinutes } from './review-refresh-policy'
import type { GitDiffLegacyEncoding } from './git-diff-legacy-encoding'
import type { ExecutionHostId } from './execution-host'
import type { EditorEndOfLine } from './editor-end-of-line'
import type { QuirkyWorkspaceLayout } from './quirky-workspace-layout'
import type { GitHubProjectSettings } from './github/project-types'
import type { VoiceSettings } from './speech/speech-types'
import type { AiVaultSearchSettings } from './ai-vault-search-settings'
import type { GitLabProjectSettings } from './gitlab-types'
import type { TaskProvider } from './task-providers'
import type { KeybindingOverrides, TerminalShortcutPolicy } from './keybindings'
import type { AppIconId } from './app-icon'
import type { SourceControlAiSettings } from './source-control-ai-types'
import type { ClaudeAgentTeamsMode } from './claude-agent-teams-tmux-compat'
import type { TerminalCustomTheme } from './terminal-custom-themes'
import type { UiLanguage } from './ui-language'
import type { PersistedNativeChatSessionOptions } from './native-chat-session-options'
import type { AgentLaunchDefaults } from './agent-launch-picker-defaults'
import type { AgentChatPermissionMode } from './agent-chat-permission-mode'
import type { ComputerAwakeMode } from './computer-awake-mode'
import type { CommitMessageAiSettings } from './commit-message-ai-types'
import type { HostSettingOverrides } from './host-setting-overrides'
import type {
  ClaudeManagedAccount,
  ClaudeManagedAccountRuntimeSelection,
  CodexManagedAccount,
  CodexManagedAccountRuntimeSelection
} from './managed-account-types'
import type { NotificationSettings } from './notification-settings-types'
import type { CtrlTabOrderMode } from './tab-types'
import type { TerminalColorOverrides } from './terminal-color-overrides'
import type { TerminalQuickCommand } from './terminal-quick-command-types'
import type { TuiAgent } from './tui-agent'
import type { StructuredAgentId } from './agent-session-provider-handle'
import type { ForkSessionHandoffSettings } from './fork-session-handoff/handoff-settings-types'
import type { ZcodePlanSite } from './zcode-plan-sites'
import type {
  AgentDashboardMode,
  BranchPrefixStrategy,
  FloatingTerminalTriggerLocation,
  JiraIssueKeyCasing,
  LeftSidebarAppearanceMode,
  OpenInApplication,
  SourceControlGroupOrder,
  SourceControlViewMode,
  TaskViewPresetId
} from './ui-chrome-types'
import type { WorktreeVisibilityDefaults } from './repo-types'
import type { WorkspaceCleanupRules } from './workspace-cleanup-policy'
import type { ApprovalCategory } from './public-rpc/public-method-spec'
import type { SavedPeer } from './consult/consult-saved-peer'
import type {
  ChatViewChoice,
  PluginApprovalSettings,
  PluginViewOff
} from './plugins/plugin-approval'

export type { WorktreeVisibilityDefaults } from './repo-types'

/** MiniMax account region used to select the quota endpoint. */
/** The consent subject the user last approved for one plugin. */
export type PluginConsentSnapshot = {
  capabilities: string[]
  services: { id: string; command: string; args: string[]; env: string[] }[]
}

export type MiniMaxEndpoint = 'overseas' | 'cn'

export type WorktreeCardLayout = 'detailed' | 'compact' | 'auto'

export type GlobalSettings = GlobalSettingsBase & {
  workspaceDir: string
  /** Host-owned defaults used when a repository has no explicit visibility override. */
  worktreeVisibilityDefaults?: WorktreeVisibilityDefaults
  /** Host-owned automatic cleanup rules; read through resolveWorkspaceCleanupPolicy. */
  workspaceCleanupPolicy?: WorkspaceCleanupRules
  /** Host-owned, off by default: trash the Claude Code transcripts of workspaces that no longer exist. */
  deleteAgentTranscriptsWithWorkspace?: boolean
  /** Per-host overrides keyed by ExecutionHostId. Effective value for a
   *  host-varying setting is `host override ?? client default`. */
  hostSettingOverrides?: Partial<Record<ExecutionHostId, HostSettingOverrides>>
  nestWorkspaces: boolean
  workspaceDirHistory?: QuirkyWorkspaceLayout[]
  refreshLocalBaseRefOnWorktreeCreate: boolean
  /** Set once the user dismisses the "local main is behind" suggestion toast, so
   *  the nudge to enable refreshLocalBaseRefOnWorktreeCreate never shows again. */
  localBaseRefSuggestionDismissed: boolean
  /** When enabled, Quirky renames a workspace's auto-generated creature branch to
   *  a short name derived from the first prompt once work begins. Users can
   *  still turn this off from global Git settings. */
  autoRenameBranchFromWork: boolean
  /** One-shot migration guard for the default-on rollout. Existing profiles
   *  without the guard are flipped on once; later explicit opt-outs stick. */
  autoRenameBranchFromWorkDefaultedOn?: boolean
  branchPrefix: BranchPrefixStrategy
  branchPrefixCustom: string
  /** Jira key casing for newly generated Jira-linked workspace and branch names.
   *  Existing workspaces and user-typed names are never rewritten. */
  jiraIssueKeyCasing?: JiraIssueKeyCasing
  theme: 'system' | 'dark' | 'light'
  appThemeLight?: string
  appThemeDark?: string
  /** Sidebar tint plus the Match Terminal mirror read by older versions. */
  leftSidebarAppearanceMode: LeftSidebarAppearanceMode
  sidebarSectionSeparators?: boolean
  leftSidebarTintColor?: string
  leftSidebarTintOpacity?: number
  uiLanguage: UiLanguage
  appIcon: AppIconId
  appFontFamily: string
  editorAutoSave: boolean
  editorFormatOnSave?: boolean
  editorInsertFinalNewline?: boolean
  /** Line ending for files with no line breaks yet; absent means auto. */
  editorEndOfLine?: EditorEndOfLine
  editorAutoSaveDelayMs: number
  editorMinimapEnabled: boolean
  /** Opt-in code-editor font; empty (the default) keeps following `terminalFontFamily`. */
  editorFontFamily?: string
  /** Defaults on for profiles saved before file-editor wrapping became configurable. */
  editorWordWrap?: boolean
  inlineGitBlame?: boolean
  /** Persisted opt-out for browser spellcheck noise in rich Markdown editing surfaces. */
  richMarkdownSpellcheckEnabled?: boolean
  /** View newly opened Markdown files start in (see markdown-default-view-mode.ts); absent = Rich. */
  markdownDefaultViewMode?: 'source' | 'rich'
  /** Whether local markdown review note controls and the review panel are shown. */
  markdownReviewToolsEnabled: boolean
  /** Why: mirrors terminal selection-paste muscle memory without mutating the
   *  normal system clipboard; Linux and macOS enable it by default, Windows
   *  leaves middle-click semantics unchanged unless the user opts in. */
  primarySelectionMiddleClickPaste?: boolean
  /** One-shot migration guard for turning the Linux default on for profiles
   *  that persisted the earlier off-by-default value. */
  primarySelectionMiddleClickPasteDefaultedForLinux?: boolean
  /** One-shot migration guard for widening the terminal-style default to
   *  Linux/macOS while preserving later explicit opt-outs. */
  primarySelectionMiddleClickPasteDefaultedForTerminalDefaults?: boolean
  terminalFontSize: number
  terminalFontFamily: string
  terminalFontWeight: number
  terminalFontWeightBold: number
  terminalLineHeight: number
  terminalScrollSensitivity: number
  terminalFastScrollSensitivity: number
  terminalTuiScrollSensitivity: number
  /** One-shot migration guard for moving inherited TUI wheel reports from 3 to 1. */
  terminalTuiScrollSensitivityDefaultedToOne?: boolean
  /** Terminal renderer policy.
   *  - 'auto': try xterm WebGL and fall back to DOM when unsupported or risky.
   *  - 'on': always try xterm WebGL.
   *  - 'off': keep terminal rendering on xterm's DOM renderer. */
  terminalGpuAcceleration: 'auto' | 'on' | 'off'
  /** Whether to enable programming-ligatures rendering via
   *  `@xterm/addon-ligatures`.
   *  - `'auto'` (default): enabled only when the configured font is known to
   *    ship ligatures (Fira Code, JetBrains Mono, Cascadia Code, etc.). This
   *    keeps the out-of-the-box experience right for users who install a
   *    ligature font without touching settings.
   *  - `'on'` / `'off'`: explicit override. Never changes when the user
   *    switches fonts, so "off" always stays off. */
  terminalLigatures: 'auto' | 'on' | 'off'
  /** Whether inline terminal images are rendered via `@xterm/addon-image`
   *  (SIXEL, iTerm2 IIP, and Kitty graphics). The addon is lazy-loaded and its
   *  canvas layers are only created once a pane actually receives an image, so
   *  idle panes retain parser/decoder setup but no decoded image storage. */
  terminalInlineImages: boolean
  /** Show recent local pasted or dropped images as chips in the pane header; on unless false. */
  terminalDroppedImagesPreview?: boolean
  /** Draw bold text in the bright ANSI palette (xterm default). Unset reads as true. */
  terminalBoldBrightColors?: boolean
  terminalCursorStyle: 'bar' | 'block' | 'underline'
  /** One-shot migration guard for moving inherited cursor defaults to block. */
  terminalCursorStyleDefaultedToBlock?: boolean
  terminalCursorBlink: boolean
  terminalThemeDark: string
  terminalCustomThemes?: TerminalCustomTheme[]
  terminalDividerColorDark: string
  terminalUseSeparateLightTheme: boolean
  terminalThemeLight: string
  terminalDividerColorLight: string
  /** One-shot guard for moving inherited terminal theme and divider defaults to Quirky Graphite. */
  terminalGraphiteDefaultsMigrated?: boolean
  terminalInactivePaneOpacity: number
  terminalActivePaneOpacity: number
  terminalPaneOpacityTransitionMs: number
  terminalDividerThicknessPx: number
  terminalBackgroundOpacity?: number
  /** xterm minimumContrastRatio floor for terminal panes (#10754). Undefined keeps the automatic,
   *  background-luminance-gated floor (3 dark / 4.5 light); 1 disables contrast correction so TUIs
   *  that rely on deliberately low contrast (Powerline seams, dimmed secondary text) render as sent. */
  terminalMinimumContrastRatio?: number
  terminalColorOverrides?: TerminalColorOverrides
  terminalPaddingX?: number
  terminalPaddingY?: number
  terminalMouseHideWhileTyping?: boolean
  terminalWordSeparator?: string
  terminalCursorOpacity?: number
  terminalQuickCommands?: TerminalQuickCommand[]
  windowBackgroundBlur?: boolean
  /** Windows-only: close (X) hides to tray instead of quitting; the tray icon is always present regardless. */
  minimizeToTrayOnClose?: boolean
  /** macOS: toggles the additive menu-bar entry (Quirky survives last-window close); doesn't change Dock behavior. */
  showMenuBarIcon?: boolean
  /** Windows convention: right-click pastes; macOS/Linux keep the context menu. */
  terminalRightClickToPaste: boolean
  /** One-shot guard distinguishing the old global true default from a per-platform choice. */
  terminalRightClickToPasteDefaultedForPlatform?: boolean

  /** Optional shell executable for new terminals on macOS and Linux. */
  terminalDefaultShell?: string
  /** Optional argv passed to the configured Unix shell for ordinary interactive panes. */
  terminalDefaultShellArgs?: string[]

  /** Account/auth location; auto follows the global Windows runtime while host/wsl pin it. */
  localAccountRuntime: 'auto' | 'host' | 'wsl'
  /** One-shot guard for migrating the legacy host default to auto. */
  localAccountRuntimeDefaultedToAutoForAllUsers?: boolean
  /** Independent from the terminal shell so users can inspect Windows vs WSL agent PATH state without changing it. */
  localAgentRuntime?: 'host' | 'wsl'

  terminalFocusFollowsMouse: boolean
  /** X11/gnome-terminal "copy on select": selecting text auto-copies to the clipboard; default off. */
  terminalClipboardOnSelect: boolean
  /** Drops the left gutter agent CLIs paint their output behind when copying a terminal selection; default on. */
  terminalCopyTrimsGutter: boolean
  /** Enables OSC 52 clipboard writes for TUIs (tmux/Zellij/nvim, incl. over SSH); default on. Clipboard *queries* stay blocked and payload size is capped, so this is write-only exposure. */
  terminalAllowOsc52Clipboard: boolean
  /** One-shot stamp: profiles saved under the old off default get flipped on once, after which an explicit opt-out sticks. */
  terminalAllowOsc52ClipboardDefaultedOnForAllUsers?: boolean
  /** Experimental Claude Agent Teams; native panes use a tmux-compatible shim so teammate output stays on the normal PTY path. */
  claudeAgentTeamsMode?: ClaudeAgentTeamsMode
  terminalScrollbackRows: number
  /** Optional app-level proxy for Electron networking and local PTYs; empty preserves system/inherited proxy env. */
  httpProxyUrl?: string
  /** Optional semicolon/comma/newline-separated bypass rules for httpProxyUrl. */
  httpProxyBypassRules?: string
  /** Optional mirror of nodejs.org/dist for the Node runtime Quirky installs on SSH and WSL servers. */
  nodeDistMirrorUrl?: string
  /** Why: corporate TLS-intercepting proxies can break HTTP/2 downloads; opt-in Chromium process-wide HTTP/1.1 switch. */
  electronHttp1CompatibilityMode?: boolean
  /** Opt-in in-app browsing (isolated guest surface); default keeps links opening in the system browser. */
  openLinksInApp: boolean
  /** Worktree-scoped localhost hostnames to distinguish tabs; opt-in since a non-localhost host can break apps binding cookies/sessions to localhost. */
  localhostWorktreeLabelsEnabled?: boolean
  /** Tracks the one-time first-use prompt for terminal link routing (avoid silently changing where links open). */
  openLinksInAppPreferencePrompted: boolean
  /** Opt-in: Shift+modifier click inverts openLinksInApp instead of always forcing the system browser. Off keeps the historical one-way escape hatch. */
  openLinksInAppModifierInverts?: boolean
  /** Show link actions on plain click in the terminal and chat; off restores modifier-click-only terminal links. */
  terminalLinkActionPopoverEnabled?: boolean
  /** Plain-click behavior for terminal links; optional for profiles saved before this setting existed. */
  terminalLinkClickBehavior?: 'actions' | 'open' | 'none'
  /** Middle mouse URL behavior; defaults to opening the primary routed destination. */
  terminalUrlMiddleClickBehavior?: 'open' | 'actions' | 'none'
  /** Chat is the default agent: the new-tab shortcut and an empty workspace open a chat. `defaultTuiAgent` keeps the real agent. */
  defaultAgentOpensChat?: boolean
  /** The engine and model a new chat starts on; absent picks the first runnable engine. */
  newChatEngine?: { agent: StructuredAgentId; model?: string }
  /** The avatar: one always-on agent chat into all of Quirky. Absent reads as `DEFAULT_AVATAR_SETTINGS`. */
  avatar?: AvatarSettings
  /** Experimental per-pane docked composer for agent terminals; off by default. */
  experimentalTerminalDock?: boolean
  /** Open the terminal composer automatically for new agent sessions; mounted panes are unchanged. */
  dockTerminalComposerByDefault?: boolean
  /** Opt-in: resume working structured chats automatically on the next launch. Off still offers
   *  the list, so the user sees exactly what would run before anything spends tokens. */
  nativeChatResumeWorkOnRestart?: boolean
  /** Chat-wide: hold a mid-turn send as an editable queued draft that goes when the turn ends
   *  (capable hosts only). Absent = on; off keeps mid-turn sends immediate. */
  nativeChatQueueFollowUps?: boolean
  /** Teach newly started native chats to create inline visuals; absent means on. */
  nativeChatInlineVisuals?: boolean
  /** Pi-Bolt only: digest tool calls locally and announce possible stalls (observation only, never steers). Absent means off. */
  piBoltProgressObservation?: boolean
  /** Pi-Bolt only: after repeated nonproductive attempts, show one reversible guidance note at a turn boundary. It never starts a turn. Absent means off; needs observation. */
  piBoltProgressAdvice?: boolean
  /** Pi-Bolt only: bounded recovery offers past advice (consult, fresh context, checkpoint preview), still with approval before any destructive step. Absent means off; needs advice. */
  piBoltProgressRecovery?: boolean
  /** Take answers from decision cards; absent means on. Off, cards stay readable and past answers stay. */
  nativeChatViewReplies?: boolean
  /** Structured chat only: Codex/Claude children inherit the whole login-shell environment.
   *  Off passes only `nativeChatShellEnvironmentVariables` (plus a PATH/locale baseline). */
  nativeChatInheritShellEnvironment?: boolean
  /** Login-shell variable names structured chat inherits while the whole environment is off. */
  nativeChatShellEnvironmentVariables?: string[]
  /** Last explicit native-chat model + option selections; live panes need an applied/dispatched record before showing a value. */
  nativeChatSessionOptions?: PersistedNativeChatSessionOptions
  /** New chats' permission mode, for agents whose chats offer modes; seeded once from Agent Permissions. */
  nativeChatPermissionMode?: AgentChatPermissionMode
  /** SKILL.md paths whose "Share with other engines" switch is off. Absent or empty shares every
   *  skill; each native chat reads it when its engine starts. */
  nativeChatUnsharedSkills?: string[]
  forkSessionHandoff?: ForkSessionHandoffSettings
  /** Per-agent new-chat defaults chosen alongside that agent's terminal permission mode. */
  agentNativeChatPermissionModes?: Partial<Record<TuiAgent, AgentChatPermissionMode>>
  /** Extra launcher rows for the worktree "Open in" submenu. VS Code is always shown first. */
  openInApplications?: OpenInApplication[]
  /** Deprecated: migration/backward-compat only. Use PersistedUIState.rightSidebarOpen. */
  rightSidebarOpenByDefault: boolean
  followSymlinkedDirectories?: boolean
  showGitIgnoredFiles?: boolean
  /** Preferred Source Control changes layout. Per-user, not per-workspace. */
  sourceControlViewMode: SourceControlViewMode
  /** Preferred Source Control group order. Per-user, not per-workspace. */
  sourceControlGroupOrder: SourceControlGroupOrder
  /** Compare base defaults to the branch upstream instead of the repo default; affects only the compare/diff view, not the PR/rebase target. Per-user. */
  sourceControlCompareAgainstUpstream: boolean
  /** Minimum time between automatic hosted-review checks. Zero uses the normal adaptive intervals. */
  reviewRefreshFloorMinutes?: ReviewRefreshFloorMinutes
  gitDiffLegacyEncoding?: GitDiffLegacyEncoding
  /** Whether to show the Quirky app name in the titlebar. */
  showTitlebarAppName: boolean
  /** Hides the Tasks sidebar button (also removes it from keyboard navigation). */
  showTasksButton: boolean
  /** Only toggles the sidebar shortcut; Automations stay reachable from Settings/View menu. */
  showAutomationsButton?: boolean
  /** Deprecated: Artifacts are always available. Use showArtifactsButton for sidebar visibility. */
  artifactsEnabled?: boolean
  /** How deep dispatched workers may nest. 1 = workers cannot dispatch sub-workers.
   *  Renderer-writable only: omitted from the SettingsUpdate RPC schema so a worker
   *  cannot raise its own cap via `quirky settings update`. */
  nestedWorkerMaxDepth?: number
  /** Release a settled worker after its grace period unless kept open. */
  orchestrationWorkerAutoReleaseEnabled?: boolean
  /** User opt-in for an attested coordinator to answer scoped worker approvals. */
  orchestrationCoordinatorWorkerApprovals?: boolean
  /** Settings > Peers. Renderer-writable only, like `nestedWorkerMaxDepth`, so an agent cannot
   *  add a peer through `quirky settings update`. */
  consultPeers?: SavedPeer[]
  /** Consults a lead may start per owner message, 1..20. Renderer-writable only, so an agent
   *  cannot raise its own cap. */
  consultBudgetPerMessage?: number
  /** Rounds a `/debate` runs when it names none, 1..10. */
  debateDefaultRounds?: number
  /** Settings > Peers: how delegated tasks pick a model by role. Renderer-writable only,
   *  like `consultPeers`, so an agent cannot re-route its own delegations. */
  delegationRouting?: DelegationRoutingPreferences
  /** Only toggles the sidebar shortcut; Skills stay reachable from Settings. */
  showSkillsButton?: boolean
  /** Only toggles the sidebar shortcut; Quirky Mobile stays reachable from Settings. */
  showMobileButton?: boolean
  /** Pinned workspaces show in one sidebar location by default; opt in to also show them in their natural groups. */
  showPinnedWorktreesInGroups?: boolean
  /** How Ctrl+Tab picks the next visible tab; optional (older profiles), readers default to MRU. */
  ctrlTabOrderMode?: CtrlTabOrderMode
  /** Quirky-first keeps app shortcuts from TUIs; terminal-first is opt-in to let shell/TUI bindings win. */
  terminalShortcutPolicy?: TerminalShortcutPolicy
  /** Floating Workspace: global surface for terminal/browser/markdown tabs outside repo/worktree context. */
  floatingTerminalEnabled: boolean
  /** Main-side new-page kill switch for paired Electron client-hosted browser placement. */
  browserClientHostedRemoteEnabled?: boolean
  /** Browser profile new tabs in a workspace use; missing = 'shared' (the Default profile). */
  browserProfileScope?: BrowserProfileScope
  /** Profile new tabs use per browser host when no repo/workspace profile applies; missing = Default. */
  browserDefaultProfileIdByHostId?: Partial<Record<ExecutionHostId, string>>
  /** Routes SSH-workspace browser pages through the workspace's SSH host; off = plain local browsing. */
  browserSshWorkspaceRoutingEnabled?: boolean
  /** Per-target opt-outs recorded from the routing error card's "Browse from this device instead". */
  browserSshWorkspaceRoutingDisabledTargetIds?: string[]
  /** Targets whose forwarding preflight the user overrode via "Try anyway" (e.g. PermitOpen allows their sites); skips the probe, never changes egress. */
  browserSshWorkspaceRoutingProbeSkippedTargetIds?: string[]
  /** One-shot migration flag for the floating-workspace default-on rollout; after migration an explicit off sticks. */
  floatingTerminalDefaultedForAllUsers?: boolean
  /** Start dir for new floating-workspace terminal tabs; empty or '~' = home dir. */
  floatingTerminalCwd: string
  /** Picker-approved floating-workspace dirs reauthorized across restarts; renderer text alone must not populate this. */
  floatingTerminalTrustedCwds?: string[]
  /** One-shot migration marker for legacy floating workspace cwd trust grants. */
  floatingTerminalCwdMigratedToAppWorkspace?: boolean
  /** Where the Floating Workspace toggle is shown; defaults to the floating button for discoverability. */
  floatingTerminalTriggerLocation: FloatingTerminalTriggerLocation
  /** Legacy keyboard-shortcut overrides; new writes go to ~/.quirky/keybindings.json, migrated once when present. */
  keybindings?: KeybindingOverrides
  diffDefaultView: 'inline' | 'side-by-side'
  diffWordWrap: boolean
  diffShowWhitespace: boolean
  /** Opt-in: single-file diffs collapse unchanged regions, as the combined diff view already does; optional for legacy settings. */
  diffCollapseUnchangedRegions?: boolean
  combinedDiffFileTreeVisibleByDefault: boolean
  /** Bot-marked comment-author logins (stored lowercased); escape hatch for review bots on regular accounts that defeat provider metadata/heuristics. */
  prBotAuthorOverrides: string[]
  notifications: NotificationSettings
  /** Countdown after a Claude agent goes idle showing time left before the prompt cache expires. */
  promptCacheTimerEnabled: boolean
  /** Prompt-cache TTL (ms); only 300000 (5 min standard) or 3600000 (1 hr, extended-TTL plans). */
  promptCacheTtlMs: number
  /** Why: durable main-owned pref so Quirky can prepare shared ~/.codex before the renderer hydrates. */
  codexManagedAccounts: CodexManagedAccount[]
  activeCodexManagedAccountId: string | null
  activeCodexManagedAccountIdsByRuntime?: CodexManagedAccountRuntimeSelection
  /** Why: persist only per-account auth (not a CLAUDE_CONFIG_DIR swap) so switching accounts doesn't fork Claude's shared chat/session context. */
  claudeManagedAccounts: ClaudeManagedAccount[]
  activeClaudeManagedAccountId: string | null
  activeClaudeManagedAccountIdsByRuntime?: ClaudeManagedAccountRuntimeSelection
  /** Dismissed the "System default may hold a copied login" notice in Settings > Accounts. */
  claudeCopiedSystemDefaultNoticeDismissed?: boolean
  /** Per-worktree shell history so ArrowUp doesn't surface other worktrees' commands (a HISTFILE for
   *  bash/zsh, a `fish_history` session name for fish). Defaults to true. */
  terminalScopeHistoryByWorktree: boolean
  /** Kill switch for hidden terminal view parking: unmount long-hidden panes while a pane-less watcher keeps PTY side effects alive. */
  terminalHiddenViewParking?: boolean
  /** Kill switch for SSH terminal parking (C1): SSH panes park like local ones; reveal restores from main's headless model, falling back to relay replay. */
  terminalSshViewParking?: boolean
  /** Kill switch for the hidden-worktree retention budget (C1): force-parks the least-recently-hidden un-parkable worktrees beyond a count budget or TTL. */
  terminalHiddenWorktreeRetentionBudget?: boolean
  /** Kill switch for the browser-guest worktree retention budget: destroys the least-recently-activated hidden worktrees' webview guests beyond an LRU count budget. */
  browserGuestWorktreeRetentionBudget?: boolean
  /** Hours a hidden browser page goes unviewed before Memory Saver frees it; 1-168, default 4. */
  browserMemorySaverHours?: number
  /** Kill switch for main-process PTY side-effect authority; on (default) = title/bell/agent facts via pty:sideEffect channel, not renderer byte parsing. */
  terminalMainSideEffectAuthority?: boolean
  /** Kill switch for main's hidden-delivery gate (Phase 4): drops PTY bytes to hidden views after model ingestion; requires terminalMainSideEffectAuthority. */
  terminalHiddenDeliveryGate?: boolean
  /** Kill switch for main's model query responder (Phase 5); active only when both Phase-4 gates are also on. */
  terminalModelQueryAuthority?: boolean
  /** Kill switch for replaying hidden output on reveal instead of restoring a snapshot. */
  terminalHiddenOutputTailReplay?: boolean
  /** Which agent to pre-select in the new-workspace composer.
   *  - null: auto (first detected agent)
   *  - 'blank': blank terminal (no agent launched)
   *  - TuiAgent: a specific agent id */
  defaultTuiAgent: TuiAgent | 'blank' | null
  /** @deprecated Retained for older peers; setup-only is now a per-create choice. */

  newWorkspaceSetupOnly?: boolean
  /** Agents hidden from picker/auto-launch; detection stays a raw PATH snapshot. */
  disabledTuiAgents: TuiAgent[]
  /** Master switch for the experimental plugin system. Off by default: no
   *  discovery, no panels, no plugin code paths run at all. */
  pluginSystemEnabled: boolean
  /** Quirky Chat for desktop tabs and Avatar; read as `!== false`. */
  chatPluginEnabled?: boolean
  /** Qualified plugin keys (`publisher.id`) the user disabled. Discovered
   *  plugins stay listed but are not activated. */
  disabledPlugins: string[]
  /** Consent records: qualified plugin key → capability/worker-trust fingerprint.
   *  A plugin whose current fingerprint differs is pending again, so an update
   *  crossing either trust boundary re-prompts before code runs. Absent key =
   *  never consented. */
  pluginConsents: Record<string, string>
  /** What the user last approved per plugin, so a reconsent dialog can show only what changed. */
  pluginConsentSnapshots: Record<string, PluginConsentSnapshot>
  /** Projects the owner lets each plugin use: qualified key → `project:<id>` / `folder:<id>`. */
  pluginProjectGrants: Record<string, string[]>
  /** Opted-in plugins → existing project and folder keys the owner left unchecked. */
  pluginFutureProjectExclusions: Record<string, string[]>
  /** How often the owner took each project back from each plugin, so consent given before ends. */
  pluginProjectWithdrawals: Record<string, Record<string, number>>
  /** Decisions on plugin agents and chat views. Main-owned: renderer writes are dropped. */
  pluginApprovals: PluginApprovalSettings
  /** The chat view picked for each agent id; absent means the default. */
  chatViewByAgent: Record<string, ChatViewChoice>
  /** Plugin views turned off after a hang or crash, by `<grantKey>/<viewId>`. Main-owned. */
  pluginViewsOff: Record<string, PluginViewOff>
  /** Local directories loaded as dev-mode plugins (manifest hot-reload). */
  devPluginPaths: string[]
  /** One-shot guard: start Claude Agent Teams hidden for existing profiles without overriding later opt-ins. */
  claudeAgentTeamsDefaultDisabledMigrated?: boolean
  /** One-shot guard: hosts saved before the remote CLI control default flip were pinned off. */
  sshRemoteCliControlExistingHostsMigrated?: boolean
  /** Why: closing a terminal with child processes kills foreground work; keep this skip separate from other confirmations. */
  skipCloseTerminalWithRunningProcessConfirm: boolean
  /** Why: deleting an automation also deletes its run history; keep this skip separate from worktree deletion. */
  skipDeleteAutomationConfirm: boolean
  /** Why: a Codex rate-limit reset spends a scarce credit on the live account; keep this skip separate from local confirmations. */
  skipCodexRateLimitResetConfirm: boolean
  /** Default preset in the new-workspace GitHub task view. */
  defaultTaskViewPreset: TaskViewPresetId
  /** Persisted last-used task source so Tasks reopens to the same provider instead of defaulting to GitHub. */
  defaultTaskSource: TaskProvider
  /** Persisted visible task providers; hides unused providers from Tasks chrome and sidebar shortcuts. */
  visibleTaskProviders: TaskProvider[]
  /** Why: one-shot guard to make Jira visible for existing profiles once, without re-adding after a later opt-out. */
  visibleTaskProvidersDefaultedForJira: boolean
  /** Persisted repo selection (cross-repo tasks view). null = sticky-all (includes future-added repos);
   *  string[] = frozen curated subset (ineligible ids dropped on load; empty after drop is treated as null). */
  defaultRepoSelection: string[] | null
  /** Persisted Linear team selection (tasks view). Same nullable-array pattern as
   *  defaultRepoSelection: null = sticky-all, string[] = frozen subset of team IDs. */
  defaultLinearTeamSelection: string[] | null
  /** Session cookie for OpenCode Go rate-limit fetching. Stored encrypted. */
  opencodeSessionCookie: string
  /** Optional OpenCode Go workspace ID override; when set, skips the workspaces lookup and fetches usage directly. */
  opencodeWorkspaceId: string
  /** Optional MiniMax group id. When empty, the usage fetcher extracts minimax_group_id_v2 from the cookie. */
  minimaxGroupId: string
  /** Comma-separated MiniMax model names to show in the status bar usage window. */
  minimaxUsageModels: string
  /** MiniMax account region; defaults to overseas for existing users. */
  minimaxEndpoint: MiniMaxEndpoint
  /** GLM Coding Plan site whose API key is saved in AI Provider Accounts; defaults to the international Z.AI console. */
  zcodePlanSite?: ZcodePlanSite
  /** Extract OAuth credentials from the local Gemini CLI for rate-limit fetching. Off by default (explicit opt-in). */
  geminiCliOAuthEnabled: boolean
  /** Read quota through Claude's OAuth usage endpoint in addition to its live statusline. Defaults on. */
  claudeOAuthUsageEnabled?: boolean
  /** Per-agent CLI command overrides. A missing key means use the catalog default binary name. */
  agentCmdOverrides: Partial<Record<TuiAgent, string>>
  /** Custom CODEX_HOME for Codex session-history discovery (defaults to ~/.codex).
   *  History-only: does not change which account/config/hooks Quirky uses. */
  codexSessionSourceHome?: {
    /** Absolute host path; empty/undefined falls back to ~/.codex. */
    host?: string
    /** Per-WSL-distro absolute Linux path; missing distro falls back to <wslHome>/.codex. */
    wsl?: Record<string, string>
  }
  /** Off stops linking new history between accounts without removing existing rollouts. Defaults on. */
  codexShareHistoryAcrossAccounts?: boolean
  /** Per-agent default CLI arguments appended after the binary/path and before prompts. */
  agentDefaultArgs?: Partial<Record<TuiAgent, string>>
  agentLaunchDefaults?: AgentLaunchDefaults
  /** Per-agent launch environment defaults used when yolo mode is exposed as env. */
  agentDefaultEnv?: Partial<Record<TuiAgent, Record<string, string>>>
  /** One-shot guard for adding yolo-mode default args to untouched agent launch profiles. */
  agentYoloDefaultsMigrated?: boolean
  /** Why: disabling must persist so startup doesn't reinstall global agent hook entries the user just removed. */
  agentStatusHooksEnabled: boolean
  /** A local agent-state-rules.json that replaces the bundled rules, for testing a rule change. */
  agentStateRulesPath?: string | null
  /** Pre-trust the worktree or folder Quirky starts an agent in, so its "trust this folder?" prompt is skipped. Defaults on. */
  agentWorkspaceTrustEnabled: boolean
  /** Why: Codex's shared server runs every tab's hooks with the first tab's env; off opts new terminals back into it. Absent reads as on. */
  codexTerminalServerIsolation?: boolean
  /** Off hides the banner on a typed `codex` that joined Codex's shared server. Absent reads as on. */
  codexSharedServerWarning?: boolean
  /** Dismissed freshness tuples: no write authority, just suppress re-nudging the same official placement/revision. */
  dismissedSkillFreshnessNudges?: string[]
  /** Why: generated tab titles are subjective, so they stay opt-in and manual renames win. */
  tabAutoGenerateTitle: boolean
  /** Why: pinned tabs can still be closed via keyboard/native-menu; this gates that behind a confirmation. Defaults on. */
  confirmClosePinnedTab: boolean
  /** Why: preview tabs reuse one slot per group, so browsing replaces the open file; off makes every open its own tab. Defaults on. */
  editorPreviewTabsEnabled: boolean
  /** When true, Quirky requests local awake assertions while hook-reported agents are working. */
  keepComputerAwakeWhileAgentsRun: boolean
  /** Optional for mixed-version compatibility; the legacy boolean maps true to Auto. */
  computerAwakeMode?: ComputerAwakeMode
  /** macOS Option key: compose layout chars (@ German, € French) vs act as Meta/Esc for readline.
   *  'auto' (default) = layout-aware via navigator.keyboard.getLayoutMap() (US → Meta, else compose);
   *  'false' = compose; 'true' = Meta on both Option keys; 'left'/'right' = only that key is Meta.
   *  See docs/terminal-option-key-layout-aware-default.md. */
  terminalMacOptionAsAlt: 'auto' | 'true' | 'false' | 'left' | 'right'
  /** One-shot migration guard for the 'auto' rollout. Old default 'true' was ambiguous (explicit vs default);
   *  on first upgrade launch, reset a persisted 'true' to 'auto' so non-US keyboards aren't broken by the stale default. */
  terminalMacOptionAsAltMigrated: boolean
  /** Whether macOS terminal input maps the physical JIS Yen (¥) key to backslash, per common terminal expectation. */
  terminalJISYenToBackslash: boolean
  experimentalMobile: boolean
  /** Grants this computer’s own paired phones permission to request updates. */
  allowPairedPhoneUpdates?: boolean
  /** Why: iOS Simulator is default-on for capable macOS hosts; this is the durable off switch (hides UI, blocks CLI attach). */
  mobileEmulatorEnabled?: boolean
  /** Preferred iOS Simulator UDID for UI auto-attach and agent CLI attach. */
  mobileEmulatorDefaultDeviceUdid?: string | null
  /** Explicit Android SDK root for when auto-discovery (ANDROID_HOME / default path) fails; null (default) auto-discovers. */
  androidSdkPath?: string | null
  /** Auto-restore window (ms) for a phone-fit PTY after the last mobile subscriber leaves.
   *  `null` (default) holds phone size indefinitely; a finite value schedules restore.
   *  Clamped on read to [5_000ms, 60min]. See docs/mobile-fit-hold.md. */
  mobileAutoRestoreFitMs: number | null
  /** Explicit custom address restored when generating future mobile pairing codes. */
  mobilePairingCustomAddress?: string | null
  /** Saved custom addresses available in both mobile pairing pickers. */
  mobilePairingCustomAddresses?: string[]
  /** Share this computer: interface picked for "Another device", kept while it is briefly disconnected. */
  runtimePairingInterface?: { name: string; address: string } | null
  /** Name this runtime reports to paired clients; empty uses the host's detected name. */
  machineName: string
  /** Experimental: floating animated pet in the bottom-right corner. Opt-in cosmetic;
   *  off never mounts the overlay, and toggling takes effect instantly (renderer-side). */
  experimentalPet: boolean
  /** Legacy persisted key from before the sidekick -> pet rename; read only during migration, new writes use experimentalPet. */
  experimentalSidekick?: boolean
  /** Experimental: left-sidebar Agents view — threaded feed of agent completions, blocking/unread state, worktree creation. */
  experimentalActivity: boolean
  /** Experimental: pop-out Kanban dashboard for monitoring and opening agent terminals across worktrees. */
  experimentalAgentDashboardPopout?: boolean
  /** Set after the one-time legacy Agents tab introduction has been acknowledged. */
  agentsSidebarIntroShown?: boolean
  /** True when the profile previously opted into the legacy Agents view. */
  agentsSidebarMigratedFromExperimental?: boolean
  /** How the Agent Dashboard opens: an in-window companion board or a separate pop-out window. Defaults to in-window. */
  experimentalAgentDashboardMode?: AgentDashboardMode
  /** Includes stale quiet agents as a fourth Agent Dashboard column. */
  experimentalAgentDashboardShowIdle?: boolean
  /** One-shot migration guard for defaulting the Agents view off; later explicit opt-ins persist normally. */
  experimentalActivityDefaultedOffForAllUsers?: boolean
  /** Experimental: persistent terminal-pane attention ring for bell + agent-completion events. Opt-in while tuning signal/noise. */
  experimentalTerminalAttention: boolean
  /** Experimental: automatically sleep completed, resumable background agent terminals. */
  experimentalAgentHibernation?: boolean
  /** Milliseconds a completed agent must stay idle before hibernation can be considered. */
  agentHibernationIdleMs?: number
  /** Experimental: opt-in preview of the updated worktree-card layout and metadata behavior. */
  experimentalNewWorktreeCardStyle?: boolean
  /** Experimental: per-workspace on-demand environment recipes and setup surface. */
  experimentalEphemeralVms?: boolean
  /** Experimental (Windows): add WSL distros as hosts, each running its own Quirky server. */
  experimentalWslHosts?: boolean
  /** Compact worktree cards: hide the metadata row when title and branch say the same thing. */
  compactWorktreeCards: boolean
  /** Card layout choice; absent reads as detailed or compact from `compactWorktreeCards`. A phone keeps its own Auto and ignores this one. */
  worktreeCardLayout?: WorktreeCardLayout
  /** Legacy persisted key from the Experimental rollout; new writes use compactWorktreeCards. */
  experimentalCompactWorktreeCards?: boolean
  /** Active non-local runtime environment for client-routed RPC; null keeps local desktop behavior. */
  activeRuntimeEnvironmentId?: string | null
  /** GitHub Project mode state (pinned/recent/active project, last view per project).
   *  Optional for pre-feature profiles; the persistence merge hydrates the default. */
  githubProjects?: GitHubProjectSettings
  /** AI commit-message config (agent, model, per-model thinking, prompt suffix). Optional to avoid migrating existing profiles. */
  commitMessageAi?: CommitMessageAiSettings
  /** Source-control AI generation settings for commit messages and hosted-review drafts. */
  sourceControlAi?: SourceControlAiSettings
  /** GitLab project preferences (pinned + recent paths). Optional for pre-GitLab profiles; persistence merge fills the default. */
  gitlabProjects?: GitLabProjectSettings
  /** One-shot cohort marker for the tab-switch keybinding swap. 'pending' =
   *  pre-existing install (seed pins old chords, then flips to 'done'); 'done' = fresh install. */
  tabSwitchKeybindingSeed?: 'pending' | 'done'
  /** Recorded once, when this build first loads the profile: 'fresh' only when no saved profile
   *  existed, so it is a new install; 'existing' for every profile saved before, whatever it holds.
   *  Only 'fresh' lets an approved default Mercury preselect it for the first avatar and bots. */
  mercuryInstallCohort?: 'fresh' | 'existing'
  /** Local voice/dictation config. Optional for pre-voice profiles; getDefaultSettings() hydrates defaults via the persistence merge. */
  voice?: VoiceSettings
  /** One-shot migration flag for the Auto dictation-mode default; after migration an explicit Toggle sticks. */
  voiceDictationModeDefaultedToAuto?: boolean
  /** Transcript full-text search consent + retention. Absent means off; nothing indexes until the user opts in. */
  aiVaultSearch?: AiVaultSearchSettings
  /** Per category, whether a public-API call from an agent runs directly or waits for the user's approval. */
  agentApprovalPolicy: Record<ApprovalCategory, 'agent' | 'ask'>
}

// Re-exported so existing importers keep one entry point; the shape lives in its
// own file because this one is at the max-lines ceiling.
export type { GhosttyImportPreview } from './ghostty-import-preview'
export type { QuirkyWorkspaceLayout } from './quirky-workspace-layout'
