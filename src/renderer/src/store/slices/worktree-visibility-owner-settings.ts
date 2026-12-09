import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { getRuntimeTargetHostId } from '@/runtime/runtime-client-target'
import { defaultScopeHost } from '@/lib/default-creation-host'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host'
import type {
  GlobalSettings,
  WorktreeVisibilityDefaults
} from '../../../../shared/global-settings-types'
import { normalizeWorktreeVisibilityDefaults } from '../../../../shared/external-worktree-visibility'
import { WORKTREE_VISIBILITY_SOURCE_DEFAULTS_RUNTIME_CAPABILITY } from '../../../../shared/protocol-version'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { AppState } from '../types'
import type { SettingsStateSetter } from './settings-owner-hydration-publication'

export type WorktreeVisibilityDefaultsByHost = Partial<
  Record<ExecutionHostId, WorktreeVisibilityDefaults | null>
>

export async function readRuntimeWorktreeVisibilityDefaults(
  environmentId: string
): Promise<WorktreeVisibilityDefaults | null | undefined> {
  try {
    const result = await callRuntimeRpc<{ settings: Partial<GlobalSettings> }>(
      { kind: 'environment', environmentId },
      'settings.get',
      undefined,
      { timeoutMs: 15_000, reuseRecentCompatibilityFailure: true }
    )
    return normalizeWorktreeVisibilityDefaults(result.settings.worktreeVisibilityDefaults) ?? null
  } catch {
    return undefined
  }
}

export type WorktreeVisibilitySnapshot = {
  defaults: WorktreeVisibilityDefaults | null | undefined
  sourceDefaultsSupported: boolean
}

export async function readRuntimeWorktreeVisibilitySnapshot(
  environmentId: string
): Promise<WorktreeVisibilitySnapshot> {
  const defaults = await readRuntimeWorktreeVisibilityDefaults(environmentId)
  const sourceDefaultsSupported =
    defaults !== undefined &&
    (await runtimeEnvironmentSupportsCapability(
      environmentId,
      WORKTREE_VISIBILITY_SOURCE_DEFAULTS_RUNTIME_CAPABILITY,
      15_000
    ).catch(() => false))
  return { defaults, sourceDefaultsSupported }
}

export function loadWorktreeVisibilityDefaults(set: SettingsStateSetter, get: () => AppState) {
  return async (owner: RuntimeClientTarget): Promise<WorktreeVisibilitySnapshot> => {
    const ownerHostId = getRuntimeTargetHostId(owner)
    const atStart = get().worktreeVisibilityDefaultsByHost[ownerHostId]
    const snapshot =
      owner.kind === 'environment'
        ? await readRuntimeWorktreeVisibilitySnapshot(owner.environmentId)
        : await window.api.settings.get().then(
            (settings) => ({
              defaults: settings.worktreeVisibilityDefaults ?? { external: 'hide' as const },
              sourceDefaultsSupported: true
            }),
            () => ({ defaults: undefined, sourceDefaultsSupported: false })
          )
    const { defaults } = snapshot
    if (defaults !== undefined) {
      // a write acknowledged during the read already owns this cache entry
      set((state) =>
        state.worktreeVisibilityDefaultsByHost[ownerHostId] === atStart
          ? {
              worktreeVisibilityDefaultsByHost: {
                ...state.worktreeVisibilityDefaultsByHost,
                [ownerHostId]: defaults
              }
            }
          : state
      )
    }
    return snapshot
  }
}

export async function hydrateOwnerWorktreeVisibilityDefaults(
  settings: GlobalSettings,
  defaultsByHost: WorktreeVisibilityDefaultsByHost
): Promise<{
  settings: GlobalSettings
  defaultsByHost: WorktreeVisibilityDefaultsByHost
  supportedRuntimeEnvironmentId: string | null
  sourceDefaultsSupportedRuntimeEnvironmentId: string | null
}> {
  // Why: visibility defaults are mirrored from the default scope host until Settings picks one.
  const target = defaultScopeHost(settings)
  if (target.kind !== 'environment') {
    return {
      settings,
      supportedRuntimeEnvironmentId: null,
      sourceDefaultsSupportedRuntimeEnvironmentId: null,
      defaultsByHost: {
        ...defaultsByHost,
        [LOCAL_EXECUTION_HOST_ID]: settings.worktreeVisibilityDefaults ?? { external: 'hide' }
      }
    }
  }
  const hostId = toRuntimeExecutionHostId(target.environmentId)
  const localDefaults =
    defaultsByHost[LOCAL_EXECUTION_HOST_ID] ?? settings.worktreeVisibilityDefaults
  const ownerDefaultsByHost = localDefaults
    ? { ...defaultsByHost, [LOCAL_EXECUTION_HOST_ID]: localDefaults }
    : defaultsByHost
  const { defaults, sourceDefaultsSupported } = await readRuntimeWorktreeVisibilitySnapshot(
    target.environmentId
  )
  if (defaults) {
    return {
      settings: { ...settings, worktreeVisibilityDefaults: defaults },
      defaultsByHost: { ...ownerDefaultsByHost, [hostId]: defaults },
      supportedRuntimeEnvironmentId: target.environmentId,
      sourceDefaultsSupportedRuntimeEnvironmentId: sourceDefaultsSupported
        ? target.environmentId
        : null
    }
  }
  if (defaults === undefined) {
    const cached = ownerDefaultsByHost[hostId]
    if (cached) {
      return {
        settings: { ...settings, worktreeVisibilityDefaults: cached },
        defaultsByHost: ownerDefaultsByHost,
        supportedRuntimeEnvironmentId: target.environmentId,
        sourceDefaultsSupportedRuntimeEnvironmentId: sourceDefaultsSupported
          ? target.environmentId
          : null
      }
    }
    const { worktreeVisibilityDefaults: _unavailable, ...settingsWithoutDefaults } = settings
    return {
      settings: settingsWithoutDefaults as GlobalSettings,
      defaultsByHost: ownerDefaultsByHost,
      supportedRuntimeEnvironmentId: null,
      sourceDefaultsSupportedRuntimeEnvironmentId: null
    }
  }
  const { worktreeVisibilityDefaults: _unsupported, ...settingsWithoutDefaults } = settings
  return {
    settings: settingsWithoutDefaults as GlobalSettings,
    defaultsByHost: { ...ownerDefaultsByHost, [hostId]: null },
    supportedRuntimeEnvironmentId: null,
    sourceDefaultsSupportedRuntimeEnvironmentId: null
  }
}
