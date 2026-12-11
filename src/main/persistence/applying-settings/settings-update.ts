import { normalizeReviewRefreshFloor } from '../../../shared/review-refresh-policy'
import { normalizeGitDiffLegacyEncoding } from '../../../shared/git-diff-legacy-encoding'
import { appThemeSettingsUpdate } from '../../../shared/app-theme-settings'
import { normalizeAgentNativeChatPermissionModes } from '../../../shared/agent-chat-permission-mode'
import { normalizeNativeChatAppearanceSettings } from '../../../shared/native-chat-appearance-settings'
import type { GlobalSettings } from '../../../shared/global-settings-types'
import { retireAtRestCommandSettings } from '../../native-chat/agent-session-wire/at-rest-command-context'
import { normalizeDisabledTuiAgents } from '../../../shared/tui-agent-selection'
import { normalizeNativeChatProviderChoices } from '../../../shared/native-chat-providers'
import { resolveNestedWorkerMaxDepth } from '../../../shared/nested-worker-depth'
import { normalizeSavedPeers } from '../../../shared/consult/consult-saved-peer'
import {
  resolveConsultBudgetPerMessage,
  resolveDebateDefaultRounds
} from '../../../shared/consult/consult-limits'
import {
  normalizeTuiAgentArgsRecord,
  normalizeTuiAgentEnvRecord
} from '../../../shared/tui-agent-launch-defaults'
import { normalizeTerminalQuickCommands } from '../../../shared/terminal-quick-commands'
import { assertTerminalQuickCommandsStorable } from '../../../shared/terminal-quick-command-prompt-limit'
import { normalizeTerminalCustomThemes } from '../../../shared/terminal-custom-themes'
import { normalizeTerminalDefaultShell } from '../../../shared/terminal-default-shell'
import { normalizeTerminalCursorStyleDefault } from '../../../shared/terminal-cursor-style-settings'
import { normalizeDesktopTerminalScrollbackRows } from '../../../shared/terminal-scrollback-policy'
import { normalizeTerminalMinimumContrastRatio } from '../../../shared/terminal-minimum-contrast-settings'
import { normalizeTaskProviderSettings } from '../../../shared/task-providers'
import { normalizeOpenInApplications } from '../../../shared/open-in-applications'
import { normalizeTerminalShortcutPolicy } from '../../../shared/keybindings'
import { normalizeSourceControlGroupOrder } from '../../../shared/source-control-group-order'
import { normalizeAppIconId } from '../../../shared/app-icon'
import { normalizeUiLanguage } from '../../../shared/ui-language'
import { normalizeWorktreeCardLayout } from '../../../shared/worktree/card-properties'
import { normalizeWorktreeVisibilityDefaults } from '../../../shared/external-worktree-visibility'
import { normalizePRBotAuthorOverrides } from '../../../shared/pr-bot-author-overrides'
import { normalizeMachineName } from '../../../shared/machine-name'
import { normalizeWorkspaceCleanupRules } from '../../../shared/workspace-cleanup-policy'
import type { PersistedState } from '../../../shared/persisted-state-types'
import {
  addMobilePairingCustomAddress,
  normalizeMobilePairingCustomAddress,
  normalizeMobilePairingCustomAddresses
} from '../../../shared/mobile-pairing-custom-address'
import {
  mergeLegacyCommitMessageAiIntoSourceControlAi,
  normalizeSourceControlAiSettings,
  projectSourceControlAiToLegacyCommitMessageAi
} from '../../../shared/source-control-ai'
import {
  PROTECTED_SECRET_SLOT,
  type ProtectedSecretPersistence
} from '../../protected-secret-persistence'
import { normalizeNotificationSettings } from './onboarding-normalization'
import { retireLegacyInstructionsForClearedTextActionRecipes } from './source-control-settings'
import { mergeForkSessionHandoffSettings } from '../../../shared/fork-session-handoff/handoff-settings-merge'
import {
  buildWorkspaceDirHistoryForUpdate,
  normalizeWorkspaceDirSetting,
  stripRetiredGlobalSettings
} from './terminal-settings-migrations'

export type SettingsMutationOperations = {
  state: PersistedState
  bumpLocalWorktreeScanGeneration: (repoId: string) => void
  removeRetainedBlob: ProtectedSecretPersistence['removeRetainedBlob']
  scheduleSave: () => void
  notifySettingsChanged: (updates: Partial<GlobalSettings>, originWebContentsId?: number) => void
}

export function updateSettings(
  operations: SettingsMutationOperations,
  updates: Partial<GlobalSettings>,
  options: { notifyListeners?: boolean; originWebContentsId?: number } = {}
): GlobalSettings {
  const sanitizedUpdates = normalizeWorkspaceDirSetting(stripRetiredGlobalSettings(updates))
  Object.assign(sanitizedUpdates, appThemeSettingsUpdate(operations.state.settings, updates))
  const linkBehavior = updates.terminalLinkClickBehavior
  if (linkBehavior === 'actions' || linkBehavior === 'open' || linkBehavior === 'none') {
    // Loaded defaults are ambiguous; synchronize the legacy switch only on an explicit write.
    sanitizedUpdates.terminalLinkActionPopoverEnabled = linkBehavior === 'actions'
  }
  // Why: coerce to boolean here (not the IPC edge) so every write path is covered and a truthy non-bool can't persist as "tray-minimize on".
  if ('minimizeToTrayOnClose' in updates) {
    sanitizedUpdates.minimizeToTrayOnClose = updates.minimizeToTrayOnClose === true
  }
  if ('showMenuBarIcon' in updates) {
    sanitizedUpdates.showMenuBarIcon = updates.showMenuBarIcon === true
  }
  if ('nestedWorkerMaxDepth' in updates) {
    sanitizedUpdates.nestedWorkerMaxDepth = resolveNestedWorkerMaxDepth({
      nestedWorkerMaxDepth: updates.nestedWorkerMaxDepth
    })
  }
  if ('consultPeers' in updates) {
    sanitizedUpdates.consultPeers = normalizeSavedPeers(updates.consultPeers)
  }
  if ('consultBudgetPerMessage' in updates) {
    sanitizedUpdates.consultBudgetPerMessage = resolveConsultBudgetPerMessage(
      updates.consultBudgetPerMessage
    )
  }
  if ('debateDefaultRounds' in updates) {
    sanitizedUpdates.debateDefaultRounds = resolveDebateDefaultRounds(updates.debateDefaultRounds)
  }
  if ('nativeChatPermissionMode' in updates || 'agentNativeChatPermissionModes' in updates) {
    sanitizedUpdates.agentNativeChatPermissionModes = normalizeAgentNativeChatPermissionModes(
      updates.agentNativeChatPermissionModes
    )
  }
  if ('worktreeCardLayout' in updates) {
    sanitizedUpdates.worktreeCardLayout = normalizeWorktreeCardLayout(updates.worktreeCardLayout)
  }
  if ('nativeChatAppearance' in updates) {
    sanitizedUpdates.nativeChatAppearance = normalizeNativeChatAppearanceSettings(
      updates.nativeChatAppearance
    )
  }
  if ('disabledTuiAgents' in updates) {
    sanitizedUpdates.disabledTuiAgents = normalizeDisabledTuiAgents(updates.disabledTuiAgents)
  }
  if ('nativeChatProviders' in updates) {
    sanitizedUpdates.nativeChatProviders = normalizeNativeChatProviderChoices(
      updates.nativeChatProviders
    )
  }
  if ('worktreeVisibilityDefaults' in updates) {
    sanitizedUpdates.worktreeVisibilityDefaults = {
      ...operations.state.settings.worktreeVisibilityDefaults,
      ...(normalizeWorktreeVisibilityDefaults(updates.worktreeVisibilityDefaults) ?? {
        external: 'hide'
      })
    }
  }
  if ('workspaceCleanupPolicy' in updates) {
    sanitizedUpdates.workspaceCleanupPolicy = normalizeWorkspaceCleanupRules(
      updates.workspaceCleanupPolicy
    )
  }
  if ('agentDefaultArgs' in updates) {
    sanitizedUpdates.agentDefaultArgs = normalizeTuiAgentArgsRecord(updates.agentDefaultArgs)
    sanitizedUpdates.agentYoloDefaultsMigrated = true
  }
  if ('agentDefaultEnv' in updates) {
    sanitizedUpdates.agentDefaultEnv = normalizeTuiAgentEnvRecord(updates.agentDefaultEnv)
    sanitizedUpdates.agentYoloDefaultsMigrated = true
  }
  if ('terminalQuickCommands' in updates) {
    const terminalQuickCommands = normalizeTerminalQuickCommands(updates.terminalQuickCommands)
    // Every local and paired save lands here, so this is where an unstorable list is refused.
    assertTerminalQuickCommandsStorable(terminalQuickCommands)
    sanitizedUpdates.terminalQuickCommands = terminalQuickCommands
  }
  if ('terminalDefaultShell' in updates) {
    sanitizedUpdates.terminalDefaultShell = normalizeTerminalDefaultShell(
      updates.terminalDefaultShell
    )
  }
  if ('terminalCustomThemes' in updates) {
    sanitizedUpdates.terminalCustomThemes = normalizeTerminalCustomThemes(
      updates.terminalCustomThemes
    )
  }
  if ('terminalCursorStyle' in updates) {
    Object.assign(
      sanitizedUpdates,
      normalizeTerminalCursorStyleDefault(
        { terminalCursorStyle: updates.terminalCursorStyle },
        { preserveExplicitValue: true }
      )
    )
  }
  if ('terminalScrollbackRows' in updates) {
    sanitizedUpdates.terminalScrollbackRows = normalizeDesktopTerminalScrollbackRows(
      updates.terminalScrollbackRows
    )
  }
  // Why here: every writer (desktop IPC, web RPC, CLI) crosses this boundary, so xterm can never be
  // handed an out-of-range floor, and undefined stays undefined to mean "automatic" (#10754).
  if ('terminalMinimumContrastRatio' in updates) {
    sanitizedUpdates.terminalMinimumContrastRatio = normalizeTerminalMinimumContrastRatio(
      updates.terminalMinimumContrastRatio
    )
  }
  if (
    'terminalTuiScrollSensitivity' in updates ||
    'terminalTuiScrollSensitivityDefaultedToOne' in updates
  ) {
    sanitizedUpdates.terminalTuiScrollSensitivityDefaultedToOne = true
  }
  if ('visibleTaskProviders' in updates || 'defaultTaskSource' in updates) {
    const taskProviderSettings = normalizeTaskProviderSettings({
      visibleTaskProviders:
        'visibleTaskProviders' in updates
          ? updates.visibleTaskProviders
          : operations.state.settings.visibleTaskProviders,
      defaultTaskSource:
        'defaultTaskSource' in updates
          ? updates.defaultTaskSource
          : operations.state.settings.defaultTaskSource
    })
    sanitizedUpdates.defaultTaskSource = taskProviderSettings.defaultTaskSource
    sanitizedUpdates.visibleTaskProviders = taskProviderSettings.visibleTaskProviders
    if ('visibleTaskProviders' in updates) {
      sanitizedUpdates.visibleTaskProvidersDefaultedForJira = true
    }
  }
  if ('gitDiffLegacyEncoding' in updates) {
    sanitizedUpdates.gitDiffLegacyEncoding = normalizeGitDiffLegacyEncoding(
      updates.gitDiffLegacyEncoding
    )
  }
  if ('autoRenameBranchFromWork' in updates || 'autoRenameBranchFromWorkDefaultedOn' in updates) {
    sanitizedUpdates.autoRenameBranchFromWorkDefaultedOn = true
  }
  if ('openInApplications' in updates) {
    sanitizedUpdates.openInApplications = normalizeOpenInApplications(updates.openInApplications)
  }
  if ('terminalShortcutPolicy' in updates) {
    sanitizedUpdates.terminalShortcutPolicy = normalizeTerminalShortcutPolicy(
      updates.terminalShortcutPolicy
    )
  }
  if ('sourceControlGroupOrder' in updates) {
    sanitizedUpdates.sourceControlGroupOrder = normalizeSourceControlGroupOrder(
      updates.sourceControlGroupOrder
    )
  }
  if ('reviewRefreshFloorMinutes' in updates) {
    sanitizedUpdates.reviewRefreshFloorMinutes = normalizeReviewRefreshFloor(
      updates.reviewRefreshFloorMinutes
    )
  }
  if ('appIcon' in updates) {
    sanitizedUpdates.appIcon = normalizeAppIconId(updates.appIcon)
  }
  if ('uiLanguage' in updates) {
    sanitizedUpdates.uiLanguage = normalizeUiLanguage(updates.uiLanguage)
  }
  if ('prBotAuthorOverrides' in updates) {
    // Why: every writer (desktop IPC, web RPC, migrations) hits this boundary, so the persisted list stays bounded and well-formed.
    sanitizedUpdates.prBotAuthorOverrides = normalizePRBotAuthorOverrides(
      updates.prBotAuthorOverrides
    )
  }
  // Why here: desktop IPC, the web RPC and the CLI all write through this boundary, so the name a
  // runtime publishes is the trimmed, bounded form no matter which client set it.
  if ('machineName' in updates) {
    sanitizedUpdates.machineName = normalizeMachineName(updates.machineName)
  }
  if ('mobilePairingCustomAddress' in updates) {
    sanitizedUpdates.mobilePairingCustomAddress = normalizeMobilePairingCustomAddress(
      updates.mobilePairingCustomAddress
    )
  }
  if ('mobilePairingCustomAddresses' in updates) {
    sanitizedUpdates.mobilePairingCustomAddresses = normalizeMobilePairingCustomAddresses(
      updates.mobilePairingCustomAddresses
    )
  }
  if (
    'mobilePairingCustomAddress' in sanitizedUpdates ||
    'mobilePairingCustomAddresses' in sanitizedUpdates
  ) {
    const mobilePairingCustomAddress =
      'mobilePairingCustomAddress' in sanitizedUpdates
        ? sanitizedUpdates.mobilePairingCustomAddress
        : operations.state.settings.mobilePairingCustomAddress
    if (mobilePairingCustomAddress) {
      sanitizedUpdates.mobilePairingCustomAddresses = addMobilePairingCustomAddress(
        sanitizedUpdates.mobilePairingCustomAddresses ??
          operations.state.settings.mobilePairingCustomAddresses ??
          [],
        mobilePairingCustomAddress
      )
    }
  }
  const historyWithPreviousLayout = buildWorkspaceDirHistoryForUpdate(
    operations.state.settings,
    sanitizedUpdates
  )
  if (historyWithPreviousLayout) {
    sanitizedUpdates.workspaceDirHistory = historyWithPreviousLayout
  }
  if ('sourceControlAi' in sanitizedUpdates) {
    sanitizedUpdates.sourceControlAi = retireLegacyInstructionsForClearedTextActionRecipes(
      sanitizedUpdates.sourceControlAi,
      operations.state.settings
    )
    const normalizedSourceControlAi = normalizeSourceControlAiSettings(
      sanitizedUpdates.sourceControlAi,
      operations.state.settings.commitMessageAi
    )
    sanitizedUpdates.sourceControlAi = normalizedSourceControlAi
    sanitizedUpdates.commitMessageAi = projectSourceControlAiToLegacyCommitMessageAi(
      normalizedSourceControlAi,
      operations.state.settings.commitMessageAi
    )
  } else if ('commitMessageAi' in sanitizedUpdates) {
    sanitizedUpdates.sourceControlAi = mergeLegacyCommitMessageAiIntoSourceControlAi(
      operations.state.settings.sourceControlAi,
      sanitizedUpdates.commitMessageAi
    )
  }
  const previousSettings = operations.state.settings
  operations.state.settings = {
    ...operations.state.settings,
    ...sanitizedUpdates,
    notifications: normalizeNotificationSettings({
      ...operations.state.settings.notifications,
      ...sanitizedUpdates.notifications
    }),
    ...mergeForkSessionHandoffSettings(operations.state.settings, sanitizedUpdates)
  }
  if ('opencodeSessionCookie' in updates && !updates.opencodeSessionCookie) {
    operations.removeRetainedBlob(PROTECTED_SECRET_SLOT.opencodeSessionCookie)
  }
  if ('httpProxyUrl' in updates && !updates.httpProxyUrl) {
    operations.removeRetainedBlob(PROTECTED_SECRET_SLOT.httpProxyUrl)
  }
  if (
    !Object.is(
      previousSettings.localWindowsRuntimeDefault,
      operations.state.settings.localWindowsRuntimeDefault
    )
  ) {
    for (const repoId of new Set(operations.state.repos.map(({ id }) => id))) {
      operations.bumpLocalWorktreeScanGeneration(repoId)
    }
  }
  operations.scheduleSave()
  const changedUpdates = {} as Partial<GlobalSettings> & Record<string, unknown>
  for (const key of Object.keys(sanitizedUpdates) as (keyof GlobalSettings)[]) {
    if (!Object.is(previousSettings[key], operations.state.settings[key])) {
      changedUpdates[String(key)] = operations.state.settings[key]
    }
  }
  retireAtRestCommandSettings(Object.keys(changedUpdates))
  if (options.notifyListeners === true && Object.keys(changedUpdates).length > 0) {
    operations.notifySettingsChanged(changedUpdates, options.originWebContentsId)
  }
  return operations.state.settings
}
