import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { toast } from 'sonner'
import {
  clearRuntimeCompatibilityCache,
  markRuntimeEnvironmentCompatible
} from '@/runtime/runtime-rpc-client'
import { unwrapRuntimeRpcResult } from '@/runtime/runtime-rpc-result'
import { assertRuntimeStatusCompatible } from '@/runtime/runtime-protocol-compat'
import type { RuntimeStatus } from '../../../../shared/runtime-types'
import { createLocalModuleLifecycle } from '../../../../shared/local-modules/lifecycle'
import { createSettingsSearchState, type SettingsSearchState } from './settings-search-state'
import { isRuntimeCatalogListingStale } from './runtime-status-hydration'
import { bumpProviderRuntimeSessionGeneration } from '@/lib/provider-runtime-context'
import { translate } from '@/i18n/i18n'
import {
  hydrateOwnerWorktreeVisibilityDefaults,
  loadWorktreeVisibilityDefaults,
  type WorktreeVisibilityDefaultsByHost
} from './worktree-visibility-owner-settings'
import { localModuleLifecycle } from './settings-actions'
import * as ownerHydration from './settings-owner-hydration-publication'
import {
  persistVisibilityAwareSettings,
  saveWorktreeVisibilityDefaults
} from './worktree-visibility-settings-write'

export type SettingsSlice = SettingsSearchState & {
  settings: GlobalSettings | null
  worktreeVisibilityDefaultsByHost: WorktreeVisibilityDefaultsByHost
  worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: string | null
  worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: string | null
  fetchSettings: (options?: ownerHydration.FetchSettingsOptions) => Promise<void>
  awaitOwnerWorktreeVisibilityDefaultsHydration: () => Promise<void>
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
  updateSettingsOrThrow: (updates: Partial<GlobalSettings>) => Promise<void>
  loadWorktreeVisibilityDefaults: ReturnType<typeof loadWorktreeVisibilityDefaults>
  saveWorktreeVisibilityDefaults: ReturnType<typeof saveWorktreeVisibilityDefaults>
  setActiveRuntimeEnvironmentPreference: (environmentId: string | null) => Promise<boolean>
}

function normalizeRuntimeEnvironmentId(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

/** Every known host has a recorded status entry, and no entry survives for a host that is gone. */
function hasCompleteRuntimeStatusCoverage(
  runtimeEnvironments: AppState['runtimeEnvironments'],
  runtimeStatusByEnvironmentId: AppState['runtimeStatusByEnvironmentId']
): boolean {
  return (
    new Set(runtimeEnvironments.map(({ id }) => id)).size === runtimeStatusByEnvironmentId.size &&
    runtimeEnvironments.every(({ id }) => runtimeStatusByEnvironmentId.has(id))
  )
}

async function verifyRuntimeEnvironmentReachable(environmentId: string | null): Promise<void> {
  if (!environmentId) {
    return
  }
  const response = await window.api.runtimeEnvironments.getStatus({
    selector: environmentId,
    timeoutMs: 15_000
  })
  const status = unwrapRuntimeRpcResult<RuntimeStatus>(response)
  assertRuntimeStatusCompatible(status)
  // Why: the switch probe already proved compatibility; avoid immediately
  // re-probing through the heavier generic runtime RPC path during hydration.
  markRuntimeEnvironmentCompatible(environmentId)
}

export const createSettingsSlice: StateCreator<AppState, [], [], SettingsSlice> = (set, get) => {
  const { bind, runtime } = createLocalModuleLifecycle(
    {
      get,
      set,
      createPublicationFence: ownerHydration.createSettingsPublicationFence,
      persistVisibilityAware: persistVisibilityAwareSettings
    },
    localModuleLifecycle
  )
  const localModules: unknown = Reflect.get(globalThis, '__quirkyLocalModules')
  if (
    typeof localModules === 'object' &&
    localModules !== null &&
    'registerState' in localModules &&
    typeof localModules.registerState === 'function'
  ) {
    localModules.registerState('src/renderer/src/store/slices/settings-actions.ts', runtime)
  }

  return {
    settings: null,
    worktreeVisibilityDefaultsByHost: {},
    worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId: null,
    worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId: null,
    ...createSettingsSearchState((state) => set(state)),

    fetchSettings: async (options) => {
      await ownerHydration.fetchSettingsWithOwnerHydration({ options, set, get })
      const {
        runtimeEnvironmentCatalogHydrated,
        runtimeEnvironments,
        runtimeStatusByEnvironmentId
      } = get()
      // Why: settings refreshes are frequent, but only incomplete host coverage needs
      // the all-host boot probe. A recorded null still means the host was checked.
      if (
        !runtimeEnvironmentCatalogHydrated ||
        !hasCompleteRuntimeStatusCoverage(runtimeEnvironments, runtimeStatusByEnvironmentId) ||
        // Why: coverage is blind to catalog edits from another client or the quirky CLI.
        isRuntimeCatalogListingStale()
      ) {
        void get().hydrateRuntimeEnvironmentStatuses()
      }
    },

    awaitOwnerWorktreeVisibilityDefaultsHydration: () =>
      ownerHydration.awaitOwnerWorktreeVisibilityDefaultsHydration(get),

    updateSettings: bind((actions) => actions.updateSettings),
    updateSettingsOrThrow: bind((actions) => actions.updateSettingsOrThrow),

    loadWorktreeVisibilityDefaults: loadWorktreeVisibilityDefaults(set, get),
    saveWorktreeVisibilityDefaults: saveWorktreeVisibilityDefaults(set, get),

    setActiveRuntimeEnvironmentPreference: async (environmentId) => {
      const nextId = normalizeRuntimeEnvironmentId(environmentId)
      const previousId = normalizeRuntimeEnvironmentId(get().settings?.activeRuntimeEnvironmentId)
      if (previousId === nextId) {
        return true
      }
      const shouldPublish = ownerHydration.createSettingsPublicationFence(true)
      try {
        clearRuntimeCompatibilityCache(nextId)
        await verifyRuntimeEnvironmentReachable(nextId)
        if (!shouldPublish()) {
          return true
        }
        const nextSettings = await window.api.settings.setActiveRuntimeEnvironmentPreference({
          environmentId: nextId
        })
        bumpProviderRuntimeSessionGeneration()
        // Why: this is a focus change, so keep other host state while hydrating only the new owner's default.
        const focusedSettings =
          (nextSettings as GlobalSettings | undefined) ??
          (get().settings ? { ...get().settings!, activeRuntimeEnvironmentId: nextId } : null)
        if (focusedSettings) {
          const atStart = get().worktreeVisibilityDefaultsByHost
          const hydrated = await hydrateOwnerWorktreeVisibilityDefaults(focusedSettings, atStart)
          if (!shouldPublish()) {
            return true
          }
          set((state) => ({
            settings: hydrated.settings,
            worktreeVisibilityDefaultsByHost: ownerHydration.mergeHydratedOwnerDefaults(
              state.worktreeVisibilityDefaultsByHost,
              atStart,
              hydrated.defaultsByHost
            ),
            worktreeVisibilityDefaultsSupportedRuntimeEnvironmentId:
              hydrated.supportedRuntimeEnvironmentId,
            worktreeVisibilitySourceDefaultsSupportedRuntimeEnvironmentId:
              hydrated.sourceDefaultsSupportedRuntimeEnvironmentId
          }))
        } else {
          set({ settings: null })
        }
        // Why: hydration is host-merged by downstream slices. Switching focus
        // should add/update the selected host without discarding other hosts.
        // Why: hydrate the newly chosen default host's catalog; other hosts keep theirs.
        await get().fetchRepos({ runtimeEnvironmentId: nextId })
        await get().fetchAllWorktrees()
        await get().fetchWorktreeLineage()
        await get().fetchBrowserSessionProfiles()
        return true
      } catch (err) {
        console.error('Failed to switch runtime environment:', err)
        toast.error(
          translate('auto.store.slices.settings.e12dab333b', 'Failed to switch servers'),
          {
            description: err instanceof Error ? err.message : String(err)
          }
        )
        return false
      }
    }
  }
}
