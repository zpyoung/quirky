import { homedir } from 'node:os'
import { normalizeWorkspaceDirInput } from '../../../shared/worktree/workspace-dir-input'
import { expandFloatingWorkspaceHomePath } from '../restoring-sessions/floating-workspace-normalization'
import type { GlobalSettings, QuirkyWorkspaceLayout } from '../../../shared/global-settings-types'
import { normalizeRuntimePathForComparison } from '../../../shared/cross-platform-path'
import {
  legacyTerminalScrollbackBytesToRows,
  normalizeDesktopTerminalScrollbackRows
} from '../../../shared/terminal-scrollback-policy'
import {
  DEFAULT_TERMINAL_THEME_DARK,
  DEFAULT_TERMINAL_THEME_LIGHT
} from '../../../shared/terminal-theme-selection'
import {
  DEFAULT_TUI_AGENT_ARGS,
  DEFAULT_TUI_AGENT_ENV,
  normalizeTuiAgentArgsRecord,
  normalizeTuiAgentEnvRecord
} from '../../../shared/tui-agent-launch-defaults'

export function normalizeWorkspaceDirSetting(
  settings: Partial<GlobalSettings>,
  defaults?: GlobalSettings
): Partial<GlobalSettings> {
  if (typeof settings.workspaceDir !== 'string') {
    return settings
  }
  const workspaceDir = expandFloatingWorkspaceHomePath(
    normalizeWorkspaceDirInput(settings.workspaceDir),
    homedir()
  )
  if (workspaceDir === settings.workspaceDir) {
    return settings
  }
  const history = defaults
    ? buildWorkspaceDirHistoryForUpdate({ ...defaults, ...settings }, { workspaceDir })
    : null
  return { ...settings, workspaceDir, ...(history ? { workspaceDirHistory: history } : {}) }
}

export function buildWorkspaceDirHistoryForUpdate(
  current: GlobalSettings,
  updates: Partial<GlobalSettings>
): QuirkyWorkspaceLayout[] | null {
  if (!('workspaceDir' in updates) && !('nestWorkspaces' in updates)) {
    return null
  }
  const nextPath = updates.workspaceDir ?? current.workspaceDir
  const nextNestWorkspaces = updates.nestWorkspaces ?? current.nestWorkspaces
  if (
    normalizeRuntimePathForComparison(nextPath) ===
      normalizeRuntimePathForComparison(current.workspaceDir) &&
    nextNestWorkspaces === current.nestWorkspaces
  ) {
    return null
  }

  const previousLayout = {
    path: current.workspaceDir,
    nestWorkspaces: current.nestWorkspaces
  }
  const existing = current.workspaceDirHistory ?? []
  const next = [...existing]
  const previousKey = getWorkspaceLayoutHistoryKey(previousLayout)
  if (!next.some((layout) => getWorkspaceLayoutHistoryKey(layout) === previousKey)) {
    next.push(previousLayout)
  }
  return next
}

export type LegacyTerminalScrollbackSettings = {
  terminalScrollbackRows?: unknown
  terminalScrollbackBytes?: unknown
}

export const LEGACY_TERMINAL_TUI_SCROLL_SENSITIVITY_DEFAULT = 3

export function readLegacyTerminalScrollbackSettings(
  settings: unknown
): LegacyTerminalScrollbackSettings {
  return settings && typeof settings === 'object'
    ? (settings as LegacyTerminalScrollbackSettings)
    : {}
}

type RetiredGlobalSettings = {
  setupScriptLaunchMode?: unknown
  terminalScrollbackBytes?: unknown
  enableGitHubAttribution?: unknown
  showAgentsSidebar?: unknown
  // Managed servers are the default SSH path now; an older build reads a missing key as off.
  experimentalManagedServers?: unknown
  // Why: #22551 kept this key in settings; it now lives in a main-owned store and must never ride along.
  opencodeGoApiKey?: unknown
  experimentalStructuredNativeChat?: unknown
  openAgentTabsInChatByDefault?: unknown
  // Chat is its own provider now; the saved switch is read once by the load-time migration.
  experimentalNativeChat?: unknown
  // Hosted relay is gone; pairing is LAN-only.
  mobilePairingConnectionMode?: unknown
  orchestrationHeartbeatsEnabled?: unknown
  orchestrationHeartbeatIntervalMinutes?: unknown
}

export function stripRetiredGlobalSettings(
  settings: Partial<GlobalSettings> | undefined
): Partial<GlobalSettings> {
  const {
    setupScriptLaunchMode: _legacySetupScriptLaunchMode,
    terminalScrollbackBytes: _legacyScrollbackBytes,
    enableGitHubAttribution: _legacyGitHubAttribution,
    showAgentsSidebar: _legacyShowAgentsSidebar,
    experimentalManagedServers: _retiredManagedServersExperiment,
    opencodeGoApiKey: _legacyOpenCodeGoApiKey,
    experimentalStructuredNativeChat: _legacyStructuredNativeChat,
    openAgentTabsInChatByDefault: _legacyChatDefaultView,
    experimentalNativeChat: _retiredNativeChatSwitch,
    mobilePairingConnectionMode: _retiredPairingConnectionMode,
    orchestrationHeartbeatsEnabled: _retiredWorkerHeartbeats,
    orchestrationHeartbeatIntervalMinutes: _retiredWorkerHeartbeatInterval,
    ...rest
  } = (settings ?? {}) as Partial<GlobalSettings> & RetiredGlobalSettings
  void _legacySetupScriptLaunchMode
  void _legacyScrollbackBytes
  void _legacyGitHubAttribution
  void _legacyShowAgentsSidebar
  void _retiredManagedServersExperiment
  void _legacyOpenCodeGoApiKey
  void _legacyStructuredNativeChat
  void _legacyChatDefaultView
  void _retiredNativeChatSwitch
  void _retiredPairingConnectionMode
  void _retiredWorkerHeartbeats
  void _retiredWorkerHeartbeatInterval
  return rest
}

/**
 * Chat UI was on but the retired Default view left new agent tabs in the terminal. Every build
 * before the retirement saved that key, so a profile without it was already upgraded.
 */
export function savedChatUiWithTerminalDefaultView(settings: unknown): boolean {
  return (
    typeof settings === 'object' &&
    settings !== null &&
    'experimentalNativeChat' in settings &&
    settings.experimentalNativeChat === true &&
    'openAgentTabsInChatByDefault' in settings &&
    settings.openAgentTabsInChatByDefault !== true
  )
}

export function migrateTerminalScrollbackRows(settings: unknown): {
  rows: number
  needsSave: boolean
} {
  const legacySettings = readLegacyTerminalScrollbackSettings(settings)
  const hasRows = Object.hasOwn(legacySettings, 'terminalScrollbackRows')
  const hasLegacyBytes = Object.hasOwn(legacySettings, 'terminalScrollbackBytes')
  const rows = hasRows
    ? normalizeDesktopTerminalScrollbackRows(legacySettings.terminalScrollbackRows)
    : legacyTerminalScrollbackBytesToRows(legacySettings.terminalScrollbackBytes)

  return {
    rows,
    needsSave: !hasRows || hasLegacyBytes || legacySettings.terminalScrollbackRows !== rows
  }
}

export function migrateTerminalTuiScrollSensitivityDefault(settings: GlobalSettings | undefined): {
  settings: Pick<
    GlobalSettings,
    'terminalTuiScrollSensitivity' | 'terminalTuiScrollSensitivityDefaultedToOne'
  >
  needsSave: boolean
} {
  const alreadyDefaultedToOne = settings?.terminalTuiScrollSensitivityDefaultedToOne === true
  const current = settings?.terminalTuiScrollSensitivity
  const shouldMoveInheritedDefault =
    !alreadyDefaultedToOne &&
    (current === undefined || current === LEGACY_TERMINAL_TUI_SCROLL_SENSITIVITY_DEFAULT)
  const terminalTuiScrollSensitivity = shouldMoveInheritedDefault ? 1 : (current ?? 1)

  return {
    settings: {
      terminalTuiScrollSensitivity,
      terminalTuiScrollSensitivityDefaultedToOne: true
    },
    needsSave: !alreadyDefaultedToOne || current === undefined
  }
}

export const LEGACY_TERMINAL_THEME_DARK = 'Ghostty Default Style Dark'
export const LEGACY_TERMINAL_THEME_LIGHT = 'Builtin Tango Light'
export const LEGACY_TERMINAL_DIVIDER_DARK = '#3f3f46'
export const LEGACY_TERMINAL_DIVIDER_LIGHT = '#d4d4d8'

const LEGACY_TERMINAL_DEFAULTS: Partial<Record<keyof GlobalSettings, unknown>> = {
  terminalThemeDark: LEGACY_TERMINAL_THEME_DARK,
  terminalThemeLight: LEGACY_TERMINAL_THEME_LIGHT,
  terminalDividerColorDark: LEGACY_TERMINAL_DIVIDER_DARK,
  terminalDividerColorLight: LEGACY_TERMINAL_DIVIDER_LIGHT
}

/** True when a terminal theme or divider setting still holds the pre-graphite default, so it counts as unset. */
export function isLegacyTerminalDefaultSetting(key: keyof GlobalSettings, value: unknown): boolean {
  return Object.hasOwn(LEGACY_TERMINAL_DEFAULTS, key) && LEGACY_TERMINAL_DEFAULTS[key] === value
}

const GRAPHITE_TERMINAL_DIVIDER_DARK = '#24262c'
const GRAPHITE_TERMINAL_DIVIDER_LIGHT = '#e3e5ea'

type TerminalGraphiteSettings = Pick<
  GlobalSettings,
  | 'terminalThemeDark'
  | 'terminalThemeLight'
  | 'terminalDividerColorDark'
  | 'terminalDividerColorLight'
  | 'terminalGraphiteDefaultsMigrated'
>

/**
 * Moves each terminal theme and divider key still on the pre-graphite default to Quirky Graphite,
 * once per profile. Any other value is a user choice and survives; the marker stops a later
 * pick of the old theme from being moved again.
 */
export function migrateTerminalGraphiteDefaults(settings: Partial<GlobalSettings>): {
  settings: TerminalGraphiteSettings
  needsSave: boolean
} {
  if (settings.terminalGraphiteDefaultsMigrated === true) {
    return {
      settings: {
        terminalThemeDark: settings.terminalThemeDark ?? DEFAULT_TERMINAL_THEME_DARK,
        terminalThemeLight: settings.terminalThemeLight ?? DEFAULT_TERMINAL_THEME_LIGHT,
        terminalDividerColorDark:
          settings.terminalDividerColorDark ?? GRAPHITE_TERMINAL_DIVIDER_DARK,
        terminalDividerColorLight:
          settings.terminalDividerColorLight ?? GRAPHITE_TERMINAL_DIVIDER_LIGHT,
        terminalGraphiteDefaultsMigrated: true
      },
      needsSave: false
    }
  }

  const moveLegacy = (current: string | undefined, legacy: string, next: string): string =>
    current === undefined || current === '' || current === legacy ? next : current

  return {
    settings: {
      terminalThemeDark: moveLegacy(
        settings.terminalThemeDark,
        LEGACY_TERMINAL_THEME_DARK,
        DEFAULT_TERMINAL_THEME_DARK
      ),
      terminalThemeLight: moveLegacy(
        settings.terminalThemeLight,
        LEGACY_TERMINAL_THEME_LIGHT,
        DEFAULT_TERMINAL_THEME_LIGHT
      ),
      terminalDividerColorDark: moveLegacy(
        settings.terminalDividerColorDark,
        LEGACY_TERMINAL_DIVIDER_DARK,
        GRAPHITE_TERMINAL_DIVIDER_DARK
      ),
      terminalDividerColorLight: moveLegacy(
        settings.terminalDividerColorLight,
        LEGACY_TERMINAL_DIVIDER_LIGHT,
        GRAPHITE_TERMINAL_DIVIDER_LIGHT
      ),
      terminalGraphiteDefaultsMigrated: true
    },
    needsSave: true
  }
}

export function getWorkspaceLayoutHistoryKey(layout: QuirkyWorkspaceLayout): string {
  return `${normalizeRuntimePathForComparison(layout.path)}:${layout.nestWorkspaces}`
}

export function migrateAgentYoloDefaults(
  settings: GlobalSettings | undefined
): Pick<GlobalSettings, 'agentDefaultArgs' | 'agentDefaultEnv' | 'agentYoloDefaultsMigrated'> {
  const existingArgs = normalizeTuiAgentArgsRecord(settings?.agentDefaultArgs)
  const existingEnv = normalizeTuiAgentEnvRecord(settings?.agentDefaultEnv)
  if (existingArgs.devin === '--permission-mode bypass') {
    existingArgs.devin = DEFAULT_TUI_AGENT_ARGS.devin
  }
  if (settings?.agentYoloDefaultsMigrated === true) {
    // Keep newly added agents manual for profiles migrated by an older build.
    // Missing keys otherwise fall through to the current (possibly yolo) defaults.
    for (const agent of Object.keys(DEFAULT_TUI_AGENT_ARGS)) {
      if (!(agent in existingArgs)) {
        existingArgs[agent as keyof typeof DEFAULT_TUI_AGENT_ARGS] = ''
      }
    }
    for (const agent of Object.keys(DEFAULT_TUI_AGENT_ENV)) {
      if (!(agent in existingEnv)) {
        existingEnv[agent as keyof typeof DEFAULT_TUI_AGENT_ENV] = {}
      }
    }
    return {
      agentDefaultArgs: existingArgs,
      agentDefaultEnv: existingEnv,
      agentYoloDefaultsMigrated: true
    }
  }

  const commandOverrides = settings?.agentCmdOverrides ?? {}
  const migratedArgs = { ...existingArgs }
  for (const [agent, args] of Object.entries(DEFAULT_TUI_AGENT_ARGS)) {
    if (agent in migratedArgs) {
      continue
    }
    if (agent in commandOverrides) {
      migratedArgs[agent as keyof typeof DEFAULT_TUI_AGENT_ARGS] = ''
      continue
    }
    migratedArgs[agent as keyof typeof DEFAULT_TUI_AGENT_ARGS] = args
  }

  const migratedEnv = { ...existingEnv }
  for (const [agent, env] of Object.entries(DEFAULT_TUI_AGENT_ENV)) {
    if (agent in migratedEnv) {
      continue
    }
    if (agent in commandOverrides) {
      migratedEnv[agent as keyof typeof DEFAULT_TUI_AGENT_ENV] = {}
      continue
    }
    migratedEnv[agent as keyof typeof DEFAULT_TUI_AGENT_ENV] = { ...env }
  }

  return {
    // Why: legacy users could only customize launch defaults via command overrides, so those agents count as already user-owned.
    agentDefaultArgs: migratedArgs,
    agentDefaultEnv: migratedEnv,
    agentYoloDefaultsMigrated: true
  }
}
