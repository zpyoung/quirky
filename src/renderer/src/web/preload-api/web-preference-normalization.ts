import { appThemeSettingsUpdate } from '../../../../shared/app-theme-settings'
import {
  isAgentChatPermissionMode,
  normalizeAgentNativeChatPermissionModes
} from '../../../../shared/agent-chat-permission-mode'
import {
  normalizeNativeChatAppearanceSettings,
  resolveNativeChatWorkDetail,
  type NativeChatWorkDetail
} from '../../../../shared/native-chat-appearance-settings'
import { normalizeAutoRenameBranchFromWorkDefaultOn } from '../../../../shared/auto-rename-branch-from-work-settings'
import {
  getDefaultSettings,
  normalizeAgentActivityDisplayMode,
  normalizeWorktreeCardProperties
} from '../../../../shared/constants'
import { normalizeContextualTourIds } from '../../../../shared/contextual-tours'
import type { ContextualTourId } from '../../../../shared/contextual-tours'
import { normalizeFeatureInteractions } from '../../../../shared/feature-interactions'
import type {
  FeatureInteractionId,
  FeatureInteractionState
} from '../../../../shared/feature-interactions'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { PairedUiState, PairingLocalUiField } from '../../../../shared/pairing-local-ui-fields'
import type { PersistedUIState } from '../../../../shared/persisted-ui-state-types'
import { normalizeStatusBarUsageMode } from '../../../../shared/status-bar-usage-mode'
import { normalizeTerminalCustomThemes } from '../../../../shared/terminal-custom-themes'
import {
  normalizeTuiAgentArgsRecord,
  normalizeTuiAgentEnvRecord
} from '../../../../shared/tui-agent-launch-defaults'
import { normalizeDisabledTuiAgents } from '../../../../shared/tui-agent-selection'
import { normalizeUiLanguage } from '../../../../shared/ui-language'
import { normalizeUsagePercentageDisplay } from '../../../../shared/usage-percentage-display'
import { mergeWorkspaceCleanupUIState } from '../../../../shared/workspace-cleanup-ui-state'
import { mergeForkSessionHandoffSettings } from '../../../../shared/fork-session-handoff/handoff-settings-merge'
import { normalizeWebWorkspaceActivity } from './fork-workspace-activity-window/web-workspace-activity-preference'
import { normalizeWebWorkspaceReviewFilters } from './fork-workspace-review-filters/web-workspace-review-preference'
export function mergeWebUIState(
  base: PersistedUIState,
  updates: Partial<PersistedUIState>
): PersistedUIState {
  const { featureInteractionTelemetryBuckets: _reserved, ...safeUpdates } =
    updates as Partial<PersistedUIState> & {
      featureInteractionTelemetryBuckets?: unknown
    }
  void _reserved
  const activity = normalizeWebWorkspaceActivity(base, safeUpdates)
  const review = normalizeWebWorkspaceReviewFilters(base, safeUpdates)
  return {
    ...base,
    ...safeUpdates,
    ...activity,
    ...review,
    showInactiveWorkspaces: activity.showSleepingWorkspaces,
    workspaceCleanup: mergeWorkspaceCleanupUIState(
      base.workspaceCleanup,
      safeUpdates.workspaceCleanup
    ),
    worktreeCardProperties: normalizeWorktreeCardProperties(
      safeUpdates.worktreeCardProperties ?? base.worktreeCardProperties
    ),
    _worktreeCardModeDefaulted:
      safeUpdates._worktreeCardModeDefaulted ?? base._worktreeCardModeDefaulted,
    agentActivityDisplayMode: normalizeAgentActivityDisplayMode(
      safeUpdates.agentActivityDisplayMode ?? base.agentActivityDisplayMode
    ),
    usagePercentageDisplay: normalizeUsagePercentageDisplay(
      safeUpdates.usagePercentageDisplay ?? base.usagePercentageDisplay
    ),
    statusBarUsageMode: normalizeStatusBarUsageMode(
      safeUpdates.statusBarUsageMode ?? base.statusBarUsageMode
    )
  }
}

export function mergeHostWebUIState(
  local: PersistedUIState,
  incoming: PairedUiState
): PersistedUIState {
  // The window is pairing-local but the legacy sleeping booleans are shared, so fold only those
  // off the host response — passing all of `incoming` would adopt a window value that leaked.
  const activity = normalizeWebWorkspaceActivity(local, {
    hideSleepingWorkspaces: incoming.hideSleepingWorkspaces,
    showSleepingWorkspaces: incoming.showSleepingWorkspaces,
    showInactiveWorkspaces: incoming.showInactiveWorkspaces
  })
  const review = normalizeWebWorkspaceReviewFilters(local, {})
  // Why `satisfies Record<...>` rather than a `Pick<...>` annotation: every member is optional in
  // PersistedUIState, so Pick would accept a literal that silently skipped a newly added member.
  const pinned = {
    automationHostFilter: local.automationHostFilter,
    hideWorkspacesFromOtherDevices: local.hideWorkspacesFromOtherDevices === true,
    manualRepoOrder: local.manualRepoOrder,
    workspaceHostOrder: local.workspaceHostOrder,
    pendingTagCatalogOps: local.pendingTagCatalogOps,
    sidebarOpen: local.sidebarOpen,
    agentsVisibleHostIds: local.agentsVisibleHostIds,
    agentsFilterRepoIds: local.agentsFilterRepoIds,
    agentsHideWorkspacesFromOtherDevices: local.agentsHideWorkspacesFromOtherDevices === true,
    agentsHideAutomationGeneratedWorkspaces: local.agentsHideAutomationGeneratedWorkspaces === true,
    agentsHideCliCreatedWorkspaces: local.agentsHideCliCreatedWorkspaces === true,
    agentsShowChildAgents: local.agentsShowChildAgents,
    agentsCompactMode: local.agentsCompactMode,
    agentsShowSearch: local.agentsShowSearch,
    agentsReadFilter: local.agentsReadFilter,
    agentsGroupBy: local.agentsGroupBy,
    activityClearedAtByPaneKey: local.activityClearedAtByPaneKey,
    manuallyUnreadTurnsByPaneKey: local.manuallyUnreadTurnsByPaneKey,
    workspaceActivityWindow: activity.workspaceActivityWindow,
    workspaceActivityCustomDays: activity.workspaceActivityCustomDays,
    hideSleepingWorkspaces: activity.workspaceActivityWindow === 'live-only',
    showSleepingWorkspaces: activity.showSleepingWorkspaces,
    showInactiveWorkspaces: activity.showSleepingWorkspaces,
    hideCompletedReviewWorkspaces: review.hideCompletedReviewWorkspaces,
    hidePassingCheckWorkspaces: review.hidePassingCheckWorkspaces
  } satisfies Record<PairingLocalUiField, unknown> & Partial<PersistedUIState>
  return {
    ...mergeWebUIState(local, incoming),
    ...pinned,
    // Old hosts omit this field; a cached arm must not make their strict ui.set reject mode changes.
    statusBarCompactChangeNoticeDismissed: incoming.statusBarCompactChangeNoticeDismissed !== false
  }
}

export function mergeFeatureInteractionState(
  current: PersistedUIState['featureInteractions'],
  incoming: PersistedUIState['featureInteractions']
): FeatureInteractionState {
  const currentNormalized = normalizeFeatureInteractions(current)
  const incomingNormalized = normalizeFeatureInteractions(incoming)
  const merged: FeatureInteractionState = { ...currentNormalized }
  for (const [id, incomingRecord] of Object.entries(incomingNormalized)) {
    const featureId = id as FeatureInteractionId
    const currentRecord = currentNormalized[featureId]
    merged[featureId] = currentRecord
      ? {
          firstInteractedAt: Math.min(
            currentRecord.firstInteractedAt,
            incomingRecord.firstInteractedAt
          ),
          interactionCount: Math.max(
            currentRecord.interactionCount,
            incomingRecord.interactionCount
          )
        }
      : incomingRecord
  }
  return merged
}

export function mergeContextualTourSeenIds(
  current: PersistedUIState['contextualToursSeenIds'],
  incoming: PersistedUIState['contextualToursSeenIds']
): ContextualTourId[] {
  const merged = new Set<ContextualTourId>(normalizeContextualTourIds(current))
  for (const id of normalizeContextualTourIds(incoming)) {
    merged.add(id)
  }
  return [...merged]
}

export function mergeOsc52ClipboardNoticePending(
  current: PersistedUIState,
  incoming: PersistedUIState
): boolean {
  return (
    current.osc52ClipboardDefaultOnNoticePending === true ||
    incoming.osc52ClipboardDefaultOnNoticePending === true
  )
}

export function mergeSettings(
  base: GlobalSettings,
  updates: Partial<GlobalSettings>,
  options: { preserveAutoRenameBranchFromWorkUpdate?: boolean } = {}
): GlobalSettings {
  const defaults = getDefaultSettings('~')
  const merged = {
    ...base,
    ...updates,
    ...appThemeSettingsUpdate(base, updates),
    notifications: {
      // Why: browser-stored settings can predate a newer notification field.
      ...defaults.notifications,
      ...base.notifications,
      ...updates.notifications
    },
    ...mergeForkSessionHandoffSettings(base, updates),
    githubProjects: {
      ...(base.githubProjects ?? defaults.githubProjects),
      ...updates.githubProjects
    } as GlobalSettings['githubProjects'],
    disabledTuiAgents: normalizeDisabledTuiAgents(
      updates.disabledTuiAgents ?? base.disabledTuiAgents
    ),
    agentDefaultArgs: normalizeTuiAgentArgsRecord(
      updates.agentDefaultArgs ?? base.agentDefaultArgs
    ),
    agentDefaultEnv: normalizeTuiAgentEnvRecord(updates.agentDefaultEnv ?? base.agentDefaultEnv),
    voice: {
      ...(base.voice ?? defaults.voice),
      ...updates.voice
    } as NonNullable<GlobalSettings['voice']>,
    activeRuntimeEnvironmentId: Object.hasOwn(updates, 'activeRuntimeEnvironmentId')
      ? (updates.activeRuntimeEnvironmentId ?? null)
      : (base.activeRuntimeEnvironmentId ?? null),
    terminalCustomThemes: normalizeTerminalCustomThemes(
      updates.terminalCustomThemes ?? base.terminalCustomThemes
    ),
    nativeChatAppearance: normalizeNativeChatAppearanceSettings(
      Object.hasOwn(updates, 'nativeChatAppearance')
        ? updates.nativeChatAppearance
        : base.nativeChatAppearance
    ),
    uiLanguage: normalizeUiLanguage(updates.uiLanguage ?? base.uiLanguage)
  }
  return {
    ...merged,
    ...normalizeAutoRenameBranchFromWorkDefaultOn(merged, {
      preserveExplicitValue: options.preserveAutoRenameBranchFromWorkUpdate
    })
  }
}

/** The host's new-chat permission default (the host seeds from it), kept only when a known mode. */
export function runtimeChatPermissionSetting(
  settings: Partial<GlobalSettings>,
  includeAgentOverrides = true
): Pick<GlobalSettings, 'nativeChatPermissionMode' | 'agentNativeChatPermissionModes'> {
  return {
    ...(isAgentChatPermissionMode(settings.nativeChatPermissionMode)
      ? { nativeChatPermissionMode: settings.nativeChatPermissionMode }
      : {}),
    ...(includeAgentOverrides
      ? {
          agentNativeChatPermissionModes: normalizeAgentNativeChatPermissionModes(
            settings.agentNativeChatPermissionModes
          )
        }
      : {})
  }
}

/** The host's Work detail when it stores one this build knows; null for an older host. */
export function runtimeWorkDetail(settings: Partial<GlobalSettings>): NativeChatWorkDetail | null {
  const value = 'nativeChatWorkDetail' in settings ? settings.nativeChatWorkDetail : undefined
  return value === 'compact' || value === 'detailed' ? value : null
}

/** Folds the host's Work detail into the local chat appearance, keeping every other key. */
export function withRuntimeWorkDetail(
  local: GlobalSettings['nativeChatAppearance'],
  workDetail: NativeChatWorkDetail
): GlobalSettings['nativeChatAppearance'] {
  return normalizeNativeChatAppearanceSettings({ ...local, workDetail })
}

/** The Work detail patch for the paired host: sent only to a host that confirmed it stores the
 *  setting, and only when the update changes the value that host holds. */
export function runtimeWorkDetailUpdate(
  updates: Partial<GlobalSettings>,
  confirmed: NativeChatWorkDetail | null
): { nativeChatWorkDetail?: NativeChatWorkDetail } {
  if (confirmed === null || !Object.hasOwn(updates, 'nativeChatAppearance')) {
    return {}
  }
  const next = resolveNativeChatWorkDetail(updates.nativeChatAppearance)
  return next === confirmed ? {} : { nativeChatWorkDetail: next }
}
