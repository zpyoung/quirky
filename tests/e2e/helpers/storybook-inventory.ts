import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { storyNameFromExport, toId } from 'storybook/internal/csf'
import { MOBILE_WEB_PAGE_ROUTES } from '../../../config/scripts/mobile-web-page-routes.mjs'
import type { SettingsNavTarget } from '../../../src/renderer/src/lib/settings-navigation-types'
import { TASK_PROVIDERS, type TaskProvider } from '../../../src/shared/task-providers'
import type { RightSidebarTab, TopLevelView } from '../../../src/shared/ui-chrome-types'
import { desktopSurfaces } from './storybook-desktop-states'
import { isLiveStoryEntry, storyIndex } from './storybook-live-entries'
import { loadPluginInventory } from './storybook-plugin-inventory'

export type LiveStory = { title: string; id: string; install?: 'bundled' | 'optional' }

function story(title: string, exportName: string, metaId = title): LiveStory {
  return { title, id: toId(metaId, storyNameFromExport(exportName)) }
}

function states(title: string, exports: string, metaId?: string): LiveStory[] {
  return exports.split(' ').map((name) => story(title, name, metaId))
}

const providers = {
  github: states(
    'Tasks/GitHub',
    'Issues PullRequests MergedPullRequests Empty NoProjects Loading Pagination Filters PermissionDenied CreateIssue IssueDetail'
  ),
  gitlab: states(
    'Tasks/GitLab',
    'MergeRequests MergeRequestFilters Issues MyTodos EmptyMergeRequests EmptyIssues EmptyTodos ' +
      'NoProjectForTodos Loading ListUnavailable RetryList TodosUnavailable RetryTodos IssuesUnavailable IssueDetails'
  ),
  linear: states(
    'Tasks/Linear',
    'DisconnectedAccount ConnectAccount AccountPermissionDenied RetryAccountConnection ' +
      'VerifyingAccount UpdateAccountAccess WorkspaceAndTeamScope AttributeFilters RemoveAttributeFilter ' +
      'FiltersRequireOneWorkspace IssueList SearchIssues IssueBoard CustomViewIssues IssuesLinkedToWorkspaces ' +
      'UpdatingBoardCard LoadingIssues NoIssues IssueLoadFailed'
  ),
  jira: states(
    'Tasks/Jira',
    'ConnectCloud ConnectServerToken ConnectServerPassword Connecting ConnectionRejected Disconnected ' +
      'List Scope Search JqlTextFallback NoLinkedIssues StatusFilters SavedFilter SaveFilter ' +
      'NoSavedFilters SavedFiltersUnavailable SiteScope JiraFavourites NoMatches LoadFailed PermissionDenied Loading'
  )
} satisfies Record<TaskProvider, LiveStory[]>

const topLevel = {
  terminal: story('Tools/Terminal', 'Regular'),
  settings: story('Settings/Navigation', 'SettingsShell'),
  tasks: story('Tasks/GitHub', 'Issues'),
  activity: story('Agents/Activity', 'GroupedByStatus'),
  automations: story('Automation/Automations', 'List'),
  space: story('Workspaces/Space', 'InAppPage'),
  skills: story('Agents/Skills', 'Discovery'),
  mobile: story('Settings/Mobile', 'DesktopMobilePage'),
  artifacts: story('Tools/Artifacts', 'SelectionAndReset'),
  plugins: story('Shell/Rails', 'PluginsPageLoading'),
  'plugin-page': story('Plugins/Issues', 'List'),
  heimdall: story('Automation/Heimdall', 'Fleet'),
  'avatar-rules': story('Agents/Avatar Rules', 'RulesList')
} satisfies Record<TopLevelView, LiveStory>

const rightSidebar = {
  explorer: story('Tools/Explorer', 'RepositoryTree'),
  search: story('Tools/Explorer', 'FileNameSearch'),
  vault: story('Tools/Sidebar', 'VaultHistoryAndTabs'),
  'session-info': story('Tools/Sidebar', 'FocusedSessionInfo'),
  workspaces: story('Workspaces/Board', 'StatusLanes'),
  'pr-checks': story('Tasks/Pull Request', 'Checks'),
  'source-control': story('Review/Source Control', 'List'),
  checks: story('Review/Checks', 'MixedResults'),
  ports: story('Tools/Ports', 'ForwardedAndDetected'),
  avatar: story('Agents/Avatar', 'EmptyConversation'),
  'needs-you': story('Agents/Needs You', 'Waiting'),
  bots: story('Agents/Bots', 'Home')
} satisfies Record<Exclude<RightSidebarTab, `plugin:${string}`>, LiveStory>

// Settings metadata is renderer-bound (store, aliases and client capabilities).
// Keep the route keys explicit, including conditional entries and repo-* instances.
const settingsRoutes = {
  'setup-guide': states('Settings/Navigation', 'OnboardingChecklist'),
  general: states(
    'Settings/General',
    'Overview WorkspaceFolder ExternalWorktrees OpenInApplications EditorAndDiffs'
  ),
  'workspace-cleanup': states('Settings/General', 'CleanupWithNoActivity CleanupReportUnavailable'),
  integrations: states(
    'Settings/Integrations',
    'DisconnectedProviders ConnectedReviewProvider CheckingReviewProviders RetryReviewProvider ConnectedTaskProvider EmptyProviderAccounts ProviderAccountsHostUnavailable'
  ),
  mobile: states(
    'Settings/Mobile',
    'MobileSettings LegacyPairedPhone GeneratingPairingCode PairingUnavailable RetryPairing NoSharedAccess ActiveSharedAccess RevokeSharedAccess CreateSharedAccess'
  ),
  agents: states(
    'Settings/Agents',
    'DetectedAgents EmptyInventory DetectingAgents HostUnavailable'
  ),
  accounts: states(
    'Settings/Accounts',
    'ExistingProviderLogins SwitchSavedAccount HostUnavailable'
  ),
  orchestration: states(
    'Settings/Orchestration',
    'InstalledSkill SkillNotInstalled CheckingSkill DiscoveryFailed'
  ),
  linear: states('Settings/Capabilities', 'LinearSkillInstalled LinearSkillMissing'),
  avatar: states('Settings/Capabilities', 'AvatarConfigured AvatarOff AvatarUnavailable'),
  peers: states('Settings/Capabilities', 'PeersConfigured PeersEmpty'),
  'mcp-servers': states(
    'Settings/Capabilities',
    'McpConfigured McpEmpty McpLoading McpLoadFailed McpHostUnavailable'
  ),
  'computer-use': states(
    'Settings/Capabilities',
    'ComputerUseReady ComputerUseNeedsPermission ComputerUseUnavailable ComputerUseChecking'
  ),
  voice: states('Settings/Capabilities', 'VoiceEmpty VoiceConfigured VoicePermissionDenied'),
  automations: states('Settings/Workflows', 'Automations AutomationsShortcutHidden'),
  'session-history': states(
    'Settings/Workflows',
    'AgentSessionSearch SessionSearchDisabled SessionSearchChecking SessionSearchIndexing SessionSearchUnavailable SessionSearchDesktopOnly SessionSearchSaveFailure'
  ),
  'session-handoff': states('Settings/Workflows', 'SessionHandoff SessionHandoffWithoutTemplates'),
  git: states(
    'Settings/Git & Source Control',
    'BranchNamingAndBaseRefs CustomBranchPrefix InvalidBranchPrefix SourceControlAiActions SourceControlAiActionsDisabled ' +
      'ProviderApiBudgets ProviderApiBudgetsLoading ProviderApiBudgetsUnavailable GitLabWithoutBudgetHeaders'
  ),
  tasks: states(
    'Settings/Workflows',
    'TaskSources TaskSourcesUnconnected TaskSourcesChecking TaskSourceStatusUnavailable'
  ),
  terminal: states(
    'Settings/Terminal',
    'TerminalDefaults CustomShell MissingShell SessionInventoryLoading SessionInventory TerminalPermissionWarning'
  ),
  'quick-commands': states('Settings/Terminal', 'QuickCommands NoQuickCommands AddQuickCommand'),
  browser: states(
    'Settings/Browser',
    'BrowserDefaults BrowserProfiles RememberedSitePermissions BrowserExtensionsUnavailable BrowserIdentityLoading BrowserIdentityRequiresReset AgentBrowserSetup BrowserImportWithoutSources'
  ),
  'mobile-emulator': states(
    'Settings/Workflows',
    'MobileEmulator MobileEmulatorDisabled MobileEmulatorChecking MobileEmulatorNeedsSetup'
  ),
  'floating-workspace': states(
    'Settings/Workflows',
    'FloatingWorkspace FloatingWorkspaceDisabled FloatingWorkspaceDesktopOnly'
  ),
  appearance: states(
    'Settings/Appearance',
    'InterfaceTheme BackgroundImage WarpThemesMissing GhosttyImport GhosttyConfigMissing GhosttyImportBusy GhosttyImportFailed'
  ),
  chat: states('Settings/Interface', 'Chat ChatMatchesTerminal'),
  input: states('Settings/Interface', 'InputAndEditing FormControls DisabledControls'),
  notifications: states(
    'Settings/Interface',
    'NotificationsEnabled NotificationsDisabled NotificationPermissionChecking NotificationPermissionPending NotificationPermissionBlocked'
  ),
  shortcuts: states(
    'Settings/Shortcuts',
    'KeyboardShortcuts NoMatchingShortcuts DisabledShortcut ConflictingShortcuts ResetCustomizedShortcut ShortcutSaveFailed KeybindingFileDiagnostics'
  ),
  stats: states(
    'Settings/Stats & Usage',
    'UsageOverview NoLocalActivity ClaudeUsageDisabled ClaudeUsageScanning ClaudeUsageEmpty ClaudeUsageScanFailed ' +
      'ClaudeUsagePopulated ClaudeUsageSharePreview OpenCodeUsageDisabled OpenCodeUsageScanning OpenCodeUsageEmpty ' +
      'OpenCodeUsageScanFailed OpenCodeUsagePopulated MuseUsageDisabled MuseUsageScanning MuseUsageEmpty MuseUsageScanFailed ' +
      'MuseUsagePopulated GrokAccountRequired GrokSubscriptionUsage CodexUsageScanning CodexUsageEmpty CodexUsageScanFailed ' +
      'CodexUsagePopulated RemoteActivity RemoteLoading RemoteUnavailable RemoteNoActivity RemoteHostRemoved'
  ),
  ssh: states(
    'Settings/Hosts',
    'NoSshHosts SavedSshHosts SshAuthenticationRefused AddSshHost SyncSshConfig SshHostsUnavailable ' +
      'ConnectedSshHost RestoreRemovedSshHost SshSyncInProgress'
  ),
  servers: states(
    'Settings/Hosts',
    'NoSavedServers AddServer RetryServerPairing ServerSshTunnel SavedServer CheckingServer ServerUnreachable ' +
      'ServerSetupWithoutSshHosts SettingUpManagedServer ManagedServerUpdate ManagedServerRollback ' +
      'ManagedServerRecovery ManagedServerSnapshotRecovery'
  ),
  'developer-permissions': states(
    'Settings/Privacy',
    'DeveloperPermissions RequestMicrophonePermission RequestInProgress PermissionsUnavailable TerminalAttributionLost LocalModulesWithoutBindings LocalNetworkTestTimeout'
  ),
  advanced: states(
    'Settings/Advanced',
    'CompatibilityRestartRequired RestartInProgress ProxyValidation UninstallInventory NothingToUninstall ' +
      'LoadingUninstallInventory UninstallInventoryUnavailable UninstallInProgress UninstallComplete AgentSleepSettings'
  ),
  dev: states('Settings/Advanced', 'DevTools DevToolsFailureToast DevToolsToastWithActions'),
  experimental: states('Settings/Advanced', 'ExperimentalFeatures HiddenExperimentalSettings'),
  plugins: states(
    'Settings/Plugins',
    'Installed NoInstalledPlugins SystemDisabled LoadingInstalled InstalledLoadFailed DevelopmentPaths ' +
      'InstallFromFolder InstallFromGit ConsentRequired PermissionsChanged ChooseProjects ProjectsUnavailable ' +
      'Rollback RollbackFailed Remove RunningChatsBlockDisable DeletePluginData PanelUnavailable ' +
      'InstalledPluginActions SavingDevelopmentPaths NoProjectsToGrant Removing'
  ),
  repo: states(
    'Settings/Projects',
    'EmptyProjects GitRepository FolderInProjectGroup CheckoutOnMultipleHosts SshCheckoutDisconnected'
  )
} satisfies Record<SettingsNavTarget, LiveStory[]>

export function desktopStoryInventory(): LiveStory[] {
  return [
    ...Object.entries(desktopSurfaces).flatMap(([title, names]) => states(title, names)),
    ...Object.values(settingsRoutes).flat(),
    ...Object.values(topLevel),
    ...Object.values(rightSidebar),
    ...TASK_PROVIDERS.flatMap((provider) => providers[provider]),
    ...states('Settings/Navigation', 'Loading SearchAndHighlight SearchNoMatches'),
    ...states(
      'Settings/Mobile',
      'DesktopInstallStep DesktopPairingCode LoadingPairedDevices PairedDevicesUnavailable DesktopPairedDevice ' +
        'RevokePhone RestoreTerminalFit EnlargedPairingCode PairingCodeWithoutQr'
    ),
    ...states(
      'Settings/Marketplace',
      'CatalogListings EmptyMarketplace CatalogLoading CatalogLoadFailed InstallFromCatalog CheckForUpdate ' +
        'InstallPreview UpdatePreview ApplyingUpdate InstallFailed MarketplaceSources AddMarketplaceSource ' +
        'CachedSource CatalogWithoutSources AlreadyCurrent'
    ),
    ...states(
      'Settings/Plugin Approvals',
      'BuiltInChatViews ChatViewTrust ChatViewNeedsNewReview ChatViewUnsupported ChatViewAlreadyAllowed ExtensionModules ExtensionAllowing ExtensionFilesMissing AgentProgramTrust AgentCommandChanged'
    ),
    ...states(
      'Controls/Button',
      'Playground Keyboard Disabled Hover FocusVisible',
      'primitives-button'
    ),
    ...states(
      'Controls/Input',
      'Playground Keyboard Disabled Invalid ReadOnly FocusVisible',
      'primitives-input'
    ),
    story('Design/Tokens', 'Gallery')
  ]
}

const mobileWeb = {
  '/h/[hostId]': states('Mobile/Workspaces', 'Default Empty Overloaded FolderWorkspace'),
  '/h/[hostId]/accounts': states('Mobile/Accounts', 'Default Empty'),
  '/h/[hostId]/agent-history/[worktreeId]': states(
    'Mobile/Agent History',
    'Default Empty Overloaded LoadFailed Retry Loading'
  ),
  '/h/[hostId]/tasks': states('Mobile/Tasks', 'Default Empty Overloaded LoadFailed Retry Loading'),
  '/h/[hostId]/files/[worktreeId]': states(
    'Mobile/Files',
    'Typical Empty LargeTree Loading LoadFailure Retry'
  ),
  '/h/[hostId]/files/preview/[worktreeId]': states(
    'Mobile/Preview',
    'Markdown Text Image Html Pdf Video Audio Loading LoadFailure Retry'
  ),
  '/h/[hostId]/source-control/[worktreeId]': states(
    'Mobile/Source Control',
    'Typical CleanWorktree FolderWorkspace'
  ),
  '/h/[hostId]/review/[worktreeId]': states('Mobile/Review', 'Typical NoChanges'),
  '/h/[hostId]/session/[worktreeId]': states('Mobile/Session', 'Terminal Chat Browser')
}

// RN Web harnesses exercise production screen content without claiming a browser route or native capture.
const mobileShellSurfaces = {
  'Mobile/Hosts':
    'Unpaired Paired FailedCredentials AuthenticationRejected TemporarilyUnavailable HostActions RemoveHost ' +
    'Usage Automations RootNavigation',
  'Mobile/Preferences':
    'SettingsMenu AppearanceSystem AppearanceLight TerminalUnpaired TerminalPaired VoiceDisconnected VoiceConfigured ' +
    'VoiceLoadError NotificationsEnabled NotificationsDisabled NotificationsBlocked ChatUiEnabled ChatUiDisabled ' +
    'BrowserDesktop BrowserPhone About',
  'Mobile/Diagnostics':
    'Troubleshoot ChecksRunning CheckResults NetworkReconnecting NetworkConnected NetworkNoEvents NetworkNoHost ' +
    'EditHost EditHostInvalidAddress EditHostSaveFailure',
  'Mobile/Onboarding':
    'SessionChoice Permissions SessionBusy PermissionsBusy SessionFailure PermissionsFailure ' +
    'ManualPairing InvalidCode MissingCode Confirmation',
  'Mobile/Attention':
    'NeedsYouEmpty NeedsYouWaiting NeedsYouRecent NeedsYouUnavailable AvatarLoading AvatarWaiting AvatarDisabled ' +
    'AvatarUnavailable AvatarRulesEmpty AvatarRulesLoading AvatarRulesPopulated AvatarRulesUnavailable ' +
    'BotsEmpty BotsLoading BotsPopulated BotsUnavailable',
  'Mobile/Shell':
    'CheckingHost DownloadProgress OpeningWorkspace WaitingForFirstFrame Offline DownloadFailed WorkspaceStopped ' +
    'WorkspaceCouldNotOpen ProfileUnreadable StatusUnreadable UnsupportedWebView CachedWorkspaceNotice ' +
    'UpdateMobile UpdateDesktop RefreshWorkspace RouteUnavailable WorkspaceServerUnreachable ' +
    'McpServersOffline McpServerEditor McpServerEditorPopulated McpServerEditorSaving ' +
    'PluginCatalog PluginCatalogEmpty PluginCatalogOffline PluginPanelClosed'
}

export function mobileWebInventory() {
  return {
    routes: MOBILE_WEB_PAGE_ROUTES.map(({ pathname }) => pathname),
    mappedRoutes: Object.keys(mobileWeb),
    stories: [
      ...Object.values(mobileWeb).flatMap((stories) => [
        ...stories,
        ...states(stories[0].title, 'Offline Reconnecting CompactLandscape Phone Tablet')
      ]),
      ...Object.entries(mobileShellSurfaces).flatMap(([title, names]) => states(title, names))
    ]
  }
}

const mobileNativeScreenRoutes = [
  'about',
  'appearance-settings',
  'avatar-rules',
  'avatar',
  'bots',
  'browser-settings',
  'connection-log',
  'h/[hostId]/edit',
  'index',
  'mobile-onboarding',
  'native-chat-settings',
  'needs-you',
  'notification-opt-in',
  'notifications',
  'pair-confirm',
  'pair-scan',
  'settings',
  'terminal-settings',
  'troubleshoot',
  'voice-settings'
]
const mobileRoutingOnly = [
  'h/[hostId]/[...page]',
  'h/[hostId]/history/[worktreeId]',
  'h/[hostId]/pr/[worktreeId]',
  'pair'
]

export async function nativeInventory() {
  const files = await readdir('mobile/app', { recursive: true })
  const routeFiles = files
    .filter(
      (file) =>
        file.endsWith('.tsx') && !file.endsWith('.web.tsx') && path.basename(file) !== '_layout.tsx'
    )
    .map((file) => file.slice(0, -4))
  const classified = [
    ...mobileNativeScreenRoutes,
    ...mobileRoutingOnly,
    ...MOBILE_WEB_PAGE_ROUTES.map(({ pathname }) =>
      pathname === '/h/[hostId]' ? 'h/[hostId]/index' : pathname.slice(1)
    )
  ]
  // Live browser and RN Web stories are not evidence of native shells, dialogs or OS grants.
  return {
    routeFiles,
    classified,
    unavailable: [
      'macOS · application menus; OS permission windows (including Screen Recording permission missing)',
      `iOS and Android · device-native presentation for route families (${mobileNativeScreenRoutes.join(', ')}); native shell for the web-backed routes. RN Web stories do not cover OS-only APIs or permissions.`,
      'No reviewed production capture assets are available; platform/state screenshots and source revisions are unverified.'
    ]
  }
}

export function pluginInventory() {
  return loadPluginInventory(states)
}

function compareInventory(
  problems: Set<string>,
  label: string,
  declared: readonly string[],
  mapped: readonly string[]
): void {
  const missing = new Set(declared)
  for (const item of mapped) {
    if (!missing.delete(item)) {
      problems.add(`${label}: stale inventory entry ${item}`)
    }
  }
  for (const item of missing) {
    problems.add(`${label}: missing inventory entry ${item}`)
  }
}

function assertNoInventoryProblems(problems: Set<string>): void {
  if (problems.size > 0) {
    throw new Error(`Storybook inventory mismatch:\n${[...problems].sort().join('\n')}`)
  }
}

export async function assertLiveStoryInventory(index: unknown): Promise<void> {
  const { entries } = storyIndex.parse(index)
  const mobile = mobileWebInventory()
  const plugins = await pluginInventory()
  const problems = new Set<string>()
  compareInventory(problems, 'Mobile web routes', mobile.routes, mobile.mappedRoutes)
  compareInventory(problems, 'Visual plugin contributions', plugins.declared, plugins.mapped)
  for (const id of plugins.missingBundledManifests) {
    problems.add(`${id}: missing bundled plugin manifest`)
  }
  for (const id of plugins.pluginsWithoutInventory) {
    problems.add(`${id}: first-party plugin manifest without an inventory`)
  }

  const approvedIds = new Set<string>()
  for (const item of [...desktopStoryInventory(), ...mobile.stories, ...plugins.stories]) {
    approvedIds.add(item.id)
    const entry = Object.hasOwn(entries, item.id) ? entries[item.id] : undefined
    if (!entry || !isLiveStoryEntry(entry) || entry.id !== item.id || entry.title !== item.title) {
      problems.add(`${item.id}: missing live story under ${item.title}`)
      continue
    }
    if (item.install) {
      const matchesInstall =
        item.install === 'optional'
          ? entry.tags.includes('optional') || entry.tags.includes('optional-plugin')
          : entry.tags.includes('bundled')
      if (!matchesInstall) {
        problems.add(`${item.id}: missing ${item.install} plugin tag`)
      }
    }
  }
  for (const [id, entry] of Object.entries(entries)) {
    if (isLiveStoryEntry(entry) && !approvedIds.has(id)) {
      problems.add(`${id}: unapproved live story under ${entry.title}`)
    }
  }
  assertNoInventoryProblems(problems)
}

export async function assertNativeRouteInventory() {
  const native = await nativeInventory()
  const problems = new Set<string>()
  compareInventory(problems, 'Mobile native routes', native.routeFiles, native.classified)
  assertNoInventoryProblems(problems)
  return native
}
