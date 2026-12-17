import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type {
  LocalModuleActionLease,
  LocalModuleLifecycle
} from '../../../../shared/local-modules/lifecycle'
import { normalizeNativeChatAppearanceSettings } from '../../../../shared/native-chat-appearance-settings'
import { normalizeTerminalQuickCommands } from '../../../../shared/terminal-quick-commands'
import { assertTerminalQuickCommandsStorable } from '../../../../shared/terminal-quick-command-prompt-limit'
import { normalizeTerminalCustomThemes } from '../../../../shared/terminal-custom-themes'
import { normalizeTaskProviderSettings } from '../../../../shared/task-providers'
import { normalizeOpenInApplications } from '../../../../shared/open-in-applications'
import { normalizeDisabledTuiAgents } from '../../../../shared/tui-agent-selection'
import {
  normalizeTuiAgentArgsRecord,
  normalizeTuiAgentEnvRecord
} from '../../../../shared/tui-agent-launch-defaults'
import { normalizeUiLanguage } from '../../../../shared/ui-language'
import { normalizeDesktopTerminalScrollbackRows } from '../../../../shared/terminal-scrollback-policy'
import {
  normalizeMobilePairingCustomAddress,
  normalizeMobilePairingCustomAddresses
} from '../../../../shared/mobile-pairing-custom-address'
import { getSettingsFocusedExecutionHostId } from '../../../../shared/execution-host'
import { createBrowserUuid } from '@/lib/browser-uuid'
import type { AppState } from '../types'
import type { SettingsStateSetter } from './settings-owner-hydration-publication'
import type { persistVisibilityAwareSettings } from './worktree-visibility-settings-write'

/** Installed collaborators; the write fence counters live behind them so revisions never fork them. */
export type SettingsActionOwner = {
  get: () => AppState
  set: SettingsStateSetter
  createPublicationFence: (invalidateOwnerHydration: boolean) => () => boolean
  persistVisibilityAware: typeof persistVisibilityAwareSettings
}

type Actions = {
  updateSettings: (
    owner: SettingsActionOwner,
    lease: LocalModuleActionLease,
    updates: Partial<GlobalSettings>
  ) => Promise<void>
  updateSettingsOrThrow: (
    owner: SettingsActionOwner,
    lease: LocalModuleActionLease,
    updates: Partial<GlobalSettings>
  ) => Promise<void>
}

type LegacyTerminalScrollbackSettingsUpdate = Partial<GlobalSettings> & {
  terminalScrollbackBytes?: unknown
}

export function normalizeSettingsUpdates(
  updates: Partial<GlobalSettings>,
  currentSettings: GlobalSettings | null
): Partial<GlobalSettings> {
  const { terminalScrollbackBytes: _legacyScrollbackBytes, ...sanitizedUpdates } =
    updates as LegacyTerminalScrollbackSettingsUpdate
  void _legacyScrollbackBytes
  if ('terminalQuickCommands' in updates) {
    sanitizedUpdates.terminalQuickCommands = normalizeTerminalQuickCommands(
      updates.terminalQuickCommands
    )
    // The web client stores its own list without main's check, so refuse here too, before any write.
    assertTerminalQuickCommandsStorable(sanitizedUpdates.terminalQuickCommands)
  }
  if ('terminalCustomThemes' in updates) {
    sanitizedUpdates.terminalCustomThemes = normalizeTerminalCustomThemes(
      updates.terminalCustomThemes
    )
  }
  if ('visibleTaskProviders' in updates || 'defaultTaskSource' in updates) {
    const taskProviderSettings = normalizeTaskProviderSettings({
      visibleTaskProviders:
        'visibleTaskProviders' in updates
          ? updates.visibleTaskProviders
          : currentSettings?.visibleTaskProviders,
      defaultTaskSource:
        'defaultTaskSource' in updates
          ? updates.defaultTaskSource
          : currentSettings?.defaultTaskSource
    })
    sanitizedUpdates.defaultTaskSource = taskProviderSettings.defaultTaskSource
    sanitizedUpdates.visibleTaskProviders = taskProviderSettings.visibleTaskProviders
  }
  if ('openInApplications' in updates) {
    sanitizedUpdates.openInApplications = normalizeOpenInApplications(updates.openInApplications, {
      createId: createBrowserUuid
    })
  }
  if ('nativeChatAppearance' in updates) {
    sanitizedUpdates.nativeChatAppearance = normalizeNativeChatAppearanceSettings(
      updates.nativeChatAppearance
    )
  }
  if ('disabledTuiAgents' in updates) {
    sanitizedUpdates.disabledTuiAgents = normalizeDisabledTuiAgents(updates.disabledTuiAgents)
  }
  if ('agentDefaultArgs' in updates) {
    sanitizedUpdates.agentDefaultArgs = normalizeTuiAgentArgsRecord(updates.agentDefaultArgs)
    sanitizedUpdates.agentYoloDefaultsMigrated = true
  }
  if ('agentDefaultEnv' in updates) {
    sanitizedUpdates.agentDefaultEnv = normalizeTuiAgentEnvRecord(updates.agentDefaultEnv)
    sanitizedUpdates.agentYoloDefaultsMigrated = true
  }
  if ('uiLanguage' in updates) {
    sanitizedUpdates.uiLanguage = normalizeUiLanguage(updates.uiLanguage)
  }
  if ('terminalScrollbackRows' in updates) {
    sanitizedUpdates.terminalScrollbackRows = normalizeDesktopTerminalScrollbackRows(
      updates.terminalScrollbackRows
    )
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
  return sanitizedUpdates
}

async function persistSettings(
  owner: SettingsActionOwner,
  updates: Partial<GlobalSettings>
): Promise<void> {
  const shouldPublish = owner.createPublicationFence(
    'activeRuntimeEnvironmentId' in updates || 'worktreeVisibilityDefaults' in updates
  )
  const state = owner.get()
  const visibilityOwnerHostId = getSettingsFocusedExecutionHostId(state.settings)
  await owner.persistVisibilityAware({
    normalizedUpdates: normalizeSettingsUpdates(updates, state.settings),
    currentSettings: state.settings,
    supportedRuntimeEnvironmentId: state.worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId,
    sourceDefaultsSupportedRuntimeEnvironmentId:
      state.worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId,
    shouldPublish,
    set: owner.set
  })
  if ('worktreeVisibilityDefaults' in updates) {
    await owner.get().fetchAllWorktrees({ visibilityOwnerHostId })
  }
}

const actions: Actions = {
  updateSettings: async (owner, _lease, updates) => {
    try {
      await persistSettings(owner, updates)
    } catch (err) {
      console.error('Failed to update settings:', err)
    }
  },
  updateSettingsOrThrow: (owner, _lease, updates) => persistSettings(owner, updates)
}

export const localModuleLifecycle: LocalModuleLifecycle<Actions, null> = {
  stateVersion: 1,
  decodeState: (transfer) => {
    // the installed owner keeps the store and publication fences; there is no generation-local data.
    if (transfer && transfer.value !== null) {
      throw new Error('Incompatible settings action state')
    }
    return null
  },
  prepare: (state) => ({ actions, snapshot: () => state })
}
