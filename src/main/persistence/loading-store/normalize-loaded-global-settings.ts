import { normalizeAppThemeSettings } from '../../../shared/app-theme-settings'
import { normalizeWorkspaceCleanupRules } from '../../../shared/workspace-cleanup-policy'
import { normalizeNativeChatAppearanceSettings } from '../../../shared/native-chat-appearance-settings'
import { getDefaultVoiceSettings } from '../../../shared/constants'
import { replaceRetiredSpeechModelId } from '../../speech/model-catalog'
import type { VoiceSettings } from '../../../shared/speech/speech-types'
import { dictationShortcutModeSettings } from '../../../shared/speech/dictation/dictation-shortcut-mode'
import { normalizePRBotAuthorOverrides } from '../../../shared/pr-bot-author-overrides'
import { normalizeTerminalQuickCommands } from '../../../shared/terminal-quick-commands'
import { normalizeOpenInApplications } from '../../../shared/open-in-applications'
import { normalizeTerminalShortcutPolicy } from '../../../shared/keybindings'
import { normalizeAppIconId } from '../../../shared/app-icon'
import { normalizeTerminalCustomThemes } from '../../../shared/terminal-custom-themes'
import { normalizeTerminalDefaultShell } from '../../../shared/terminal-default-shell'
import { projectSourceControlAiToLegacyCommitMessageAi } from '../../../shared/source-control-ai'
import { normalizeUiLanguage } from '../../../shared/ui-language'
import { BRAINSTORM_INSTRUCTIONS_MAX_LENGTH } from '../../../shared/agent-session-brainstorm/brainstorm-events'
import { normalizeNativeChatShellEnvironmentVariables } from '../../../shared/native-chat-shell-environment'
import {
  loadedChatPermissionSetting,
  normalizeAgentNativeChatPermissionModes
} from '../../../shared/agent-chat-permission-mode'
import {
  normalizeWorkspaceDirSetting,
  stripRetiredGlobalSettings
} from '../applying-settings/terminal-settings-migrations'
import { readLegacySidekickFlag } from '../applying-settings/onboarding-normalization'
import { normalizeMachineName } from '../../../shared/machine-name'
import type { PersistedState } from '../../../shared/persisted-state-types'
import { normalizeSavedPeers } from '../../../shared/consult/consult-saved-peer'
import {
  resolveConsultBudgetPerMessage,
  resolveDebateDefaultRounds
} from '../../../shared/consult/consult-limits'
import type { PreparedLoadedTerminalSettings } from './prepare-loaded-terminal-settings'
import type { PreparedLoadedProfileSettings } from './prepare-loaded-profile-settings'

function normalizeBrainstormInstructions(value: unknown): string {
  return typeof value === 'string' && value.length <= BRAINSTORM_INSTRUCTIONS_MAX_LENGTH
    ? value
    : ''
}

const MAX_UNSHARED_SKILL_PATHS = 2000

function normalizeUnsharedSkillPaths(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const paths = new Set<string>()
  for (const entry of value) {
    const path = typeof entry === 'string' ? entry.trim() : ''
    if (path) {
      paths.add(path)
    }
  }
  return [...paths].slice(0, MAX_UNSHARED_SKILL_PATHS)
}

export function normalizeLoadedGlobalSettings(
  parsed: PersistedState,
  terminal: PreparedLoadedTerminalSettings,
  profile: PreparedLoadedProfileSettings
): PersistedState['settings'] {
  const {
    defaults,
    migratedExternalVisibility,
    migratedTerminalScrollback,
    migratedTerminalTuiScrollSensitivity,
    migratedTerminalGraphiteDefaults,
    migratedSourceControlAi,
    migratedOptionAsAlt,
    migratedFloatingTerminalEnabled,
    migratedOsc52Clipboard,
    migratedFloatingTerminalCwd,
    migratedFloatingTerminalTrustedCwds
  } = terminal
  const {
    migratedExperimentalActivity,
    migratedAutoRenameBranchFromWork,
    migratedTerminalCursorStyle,
    migratedTerminalLineHeight,
    terminalRightClickToPasteDefaultedForPlatform,
    taskProviderSettings,
    primarySelectionDefaultedForLinux,
    primarySelectionDefaultedForTerminalDefaults,
    migratePrimarySelectionPlatformDefault,
    stampPrimarySelectionTerminalDefaults,
    migratedDisabledTuiAgents,
    migratedAgentYoloDefaults,
    migratedWindowsRuntimeDefault,
    migratedLocalAccountRuntime,
    loadedCompactWorktreeCards,
    mobilePairingCustomAddress,
    mobilePairingCustomAddresses,
    normalizedNotifications,
    normalizedSourceControlGroupOrder
  } = profile
  const voice = {
    ...getDefaultVoiceSettings(),
    ...parsed.settings?.voice,
    ...migrateDictationShortcutMode(parsed.settings)
  }

  return {
    ...defaults.settings,
    // Why (#7977): v1.4.130 onboarding persisted this as a plain boolean, making the
    // old default indistinguishable from a real opt-in. Preserve stored `true`; only
    // the default changed.
    ...normalizeWorkspaceDirSetting(stripRetiredGlobalSettings(parsed.settings), defaults.settings),
    ...normalizeAppThemeSettings(parsed.settings),
    nativeChatAppearance: normalizeNativeChatAppearanceSettings(
      parsed.settings?.nativeChatAppearance
    ),
    worktreeVisibilityDefaults: migratedExternalVisibility.defaults,
    workspaceCleanupPolicy: normalizeWorkspaceCleanupRules(parsed.settings?.workspaceCleanupPolicy),
    prBotAuthorOverrides: normalizePRBotAuthorOverrides(parsed.settings?.prBotAuthorOverrides),
    // Why: v1.3.42 renamed the sidekick setting to pet; carry the old flag forward once so enabled users don't lose it.
    experimentalPet: parsed.settings?.experimentalPet ?? readLegacySidekickFlag(parsed) ?? false,
    // Why: early builds saved the disabled default; flip Linux/macOS profiles once to match platform, guards keep opt-outs.
    primarySelectionMiddleClickPaste: migratePrimarySelectionPlatformDefault
      ? true
      : (parsed.settings?.primarySelectionMiddleClickPaste ??
        defaults.settings.primarySelectionMiddleClickPaste),
    primarySelectionMiddleClickPasteDefaultedForLinux:
      primarySelectionDefaultedForLinux ||
      (process.platform === 'linux' && migratePrimarySelectionPlatformDefault),
    primarySelectionMiddleClickPasteDefaultedForTerminalDefaults:
      primarySelectionDefaultedForTerminalDefaults || stampPrimarySelectionTerminalDefaults,
    ...migratedAutoRenameBranchFromWork,
    ...migratedTerminalCursorStyle,
    terminalLineHeight: migratedTerminalLineHeight,
    // Why: the old true default was inherited, but false was always an explicit opt-out and must survive this one-shot reset.
    terminalRightClickToPaste: terminalRightClickToPasteDefaultedForPlatform
      ? (parsed.settings?.terminalRightClickToPaste ?? defaults.settings.terminalRightClickToPaste)
      : parsed.settings?.terminalRightClickToPaste === false
        ? false
        : defaults.settings.terminalRightClickToPaste,
    terminalRightClickToPasteDefaultedForPlatform: true,
    ...migratedTerminalTuiScrollSensitivity.settings,
    ...migratedTerminalGraphiteDefaults.settings,
    experimentalActivity: migratedExperimentalActivity,
    experimentalActivityDefaultedOffForAllUsers: true,
    // Preserve the legacy opt-in so the one-time introduction copy can target existing users.
    agentsSidebarMigratedFromExperimental:
      parsed.settings?.agentsSidebarMigratedFromExperimental === true ||
      migratedExperimentalActivity,
    // Why: compact worktree cards graduated from Experimental; preserve the old opt-in for rollout-era profiles.
    compactWorktreeCards: loadedCompactWorktreeCards,
    experimentalCompactWorktreeCards: undefined,
    terminalMacOptionAsAlt: migratedOptionAsAlt,
    terminalMacOptionAsAltMigrated: true,
    localWindowsRuntimeDefault: migratedWindowsRuntimeDefault,
    localAccountRuntime: migratedLocalAccountRuntime,
    localAccountRuntimeDefaultedToAutoForAllUsers: true,
    ...migratedOsc52Clipboard,
    floatingTerminalEnabled: migratedFloatingTerminalEnabled,
    floatingTerminalDefaultedForAllUsers: true,
    floatingTerminalCwd: migratedFloatingTerminalCwd,
    floatingTerminalTrustedCwds: migratedFloatingTerminalTrustedCwds,
    floatingTerminalCwdMigratedToAppWorkspace: true,
    terminalScrollbackRows: migratedTerminalScrollback.rows,
    terminalDefaultShell: normalizeTerminalDefaultShell(parsed.settings?.terminalDefaultShell),
    terminalQuickCommands: normalizeTerminalQuickCommands(parsed.settings?.terminalQuickCommands),
    consultPeers: normalizeSavedPeers(parsed.settings?.consultPeers),
    consultBudgetPerMessage: resolveConsultBudgetPerMessage(
      parsed.settings?.consultBudgetPerMessage
    ),
    debateDefaultRounds: resolveDebateDefaultRounds(parsed.settings?.debateDefaultRounds),
    terminalCustomThemes: normalizeTerminalCustomThemes(parsed.settings?.terminalCustomThemes),
    appIcon: normalizeAppIconId(parsed.settings?.appIcon),
    mobilePairingCustomAddress,
    mobilePairingCustomAddresses,
    machineName: normalizeMachineName(parsed.settings?.machineName),
    // Why: persisted settings may be hand-edited or from older builds; keep tray-minimize false unless stored value is true.
    minimizeToTrayOnClose: parsed.settings?.minimizeToTrayOnClose === true,
    // Why: missing means default-on; round-trips unchanged on non-mac since darwin consumers gate the effect.
    showMenuBarIcon: parsed.settings?.showMenuBarIcon !== false,
    uiLanguage: normalizeUiLanguage(parsed.settings?.uiLanguage),
    brainstormInstructions: normalizeBrainstormInstructions(
      parsed.settings?.brainstormInstructions
    ),
    // Why: the structured runtime reads these per launch; a malformed hand-edited value must not fail a chat.
    nativeChatInheritShellEnvironment: parsed.settings?.nativeChatInheritShellEnvironment !== false,
    nativeChatShellEnvironmentVariables: normalizeNativeChatShellEnvironmentVariables(
      parsed.settings?.nativeChatShellEnvironmentVariables
    ),
    nativeChatUnsharedSkills: normalizeUnsharedSkillPaths(
      parsed.settings?.nativeChatUnsharedSkills
    ),
    // Why: the next settings save stores the seed; until then a reload derives the same one.
    agentNativeChatPermissionModes: normalizeAgentNativeChatPermissionModes(
      parsed.settings?.agentNativeChatPermissionModes
    ),
    nativeChatPermissionMode: loadedChatPermissionSetting(
      parsed.settings?.nativeChatPermissionMode,
      {
        ...migratedAgentYoloDefaults,
        terminalWindowsShell: parsed.settings?.terminalWindowsShell
      },
      process.platform
    ),
    defaultTaskSource: taskProviderSettings.defaultTaskSource,
    visibleTaskProviders: taskProviderSettings.visibleTaskProviders,
    visibleTaskProvidersDefaultedForJira: true,
    terminalShortcutPolicy: normalizeTerminalShortcutPolicy(
      parsed.settings?.terminalShortcutPolicy
    ),
    disabledTuiAgents: migratedDisabledTuiAgents,
    ...migratedAgentYoloDefaults,
    claudeAgentTeamsDefaultDisabledMigrated: true,
    sshRemoteCliControlExistingHostsMigrated: true,
    openInApplications: normalizeOpenInApplications(parsed.settings?.openInApplications, {
      seedDefaults: true
    }),
    notifications: normalizedNotifications,
    sourceControlAi: migratedSourceControlAi,
    sourceControlGroupOrder: normalizedSourceControlGroupOrder,
    // Why: rollback builds still read commitMessageAi, so refresh the legacy projection from sourceControlAi for compat.
    commitMessageAi: projectSourceControlAiToLegacyCommitMessageAi(
      migratedSourceControlAi,
      parsed.settings?.commitMessageAi ?? defaults.settings.commitMessageAi
    ),
    voice: { ...voice, sttModel: replaceRetiredSpeechModelId(voice.sttModel) },
    voiceDictationModeDefaultedToAuto: true
  }
}

function migrateDictationShortcutMode(
  settings: PersistedState['settings'] | undefined
): Pick<VoiceSettings, 'dictationMode' | 'dictationHoldToRecord'> {
  const stored: { dictationMode?: unknown; dictationHoldToRecord?: unknown } = settings?.voice ?? {}
  if (stored.dictationMode === 'hold') {
    return dictationShortcutModeSettings('hold')
  }
  // Builds that stored Auto wrote 'auto'. A 'toggle' saved before the marker was everyone's old default.
  const dictationHoldToRecord =
    stored.dictationMode === 'auto' ||
    (typeof stored.dictationHoldToRecord === 'boolean'
      ? stored.dictationHoldToRecord
      : settings?.voiceDictationModeDefaultedToAuto !== true)
  return dictationShortcutModeSettings(dictationHoldToRecord ? 'auto' : 'toggle')
}
