import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type {
  LocalModuleActionLease,
  LocalModuleLifecycle
} from '../../../../shared/local-modules/lifecycle'
import { getSettingsFocusedExecutionHostId } from '../../../../shared/execution-host'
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
    normalizedUpdates: updates,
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
