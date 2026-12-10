import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import {
  isConnectedRuntimeHostState,
  runtimeHostConnectionStateForEntry
} from '@/runtime/runtime-host-connection-state'
import {
  getRuntimeTargetHostId,
  runtimeTargetEnvironmentId,
  runtimeTargetForOwnerEnvironment
} from '@/runtime/runtime-client-target'
import type { ExecutionHostId } from '../../../../shared/execution-host'
import type { WorktreeVisibilityDefaults } from '../../../../shared/global-settings-types'
import type { WorktreeVisibilitySnapshot } from '@/store/slices/worktree-visibility-owner-settings'
import type { SettingsHostScope } from './settings-host-scope'

/** The external worktree visibility defaults of the host the Settings picker names. */
export function useWorktreeVisibilityDefaults(scope: SettingsHostScope): {
  loading: boolean
  /** The host never answered; distinct from null defaults, which mean an older host. */
  unavailable: boolean
  defaults: WorktreeVisibilityDefaults | undefined
  sourceDefaultsSupported: boolean
} {
  const ownerHostId = getRuntimeTargetHostId(scope.target)
  const environmentId = runtimeTargetEnvironmentId(scope.target)
  const load = useAppStore((state) => state.loadWorktreeVisibilityDefaults)
  const defaults = useAppStore((state) => state.worktreeVisibilityDefaultsByHost[ownerHostId])
  const connected = useAppStore((state) =>
    environmentId
      ? isConnectedRuntimeHostState(
          runtimeHostConnectionStateForEntry(state.runtimeStatusByEnvironmentId.get(environmentId))
        )
      : true
  )
  const [loaded, setLoaded] = useState<{
    ownerHostId: ExecutionHostId
    snapshot: WorktreeVisibilitySnapshot
  } | null>(null)
  const { available } = scope
  useEffect(() => {
    if (!available) {
      return
    }
    let current = true
    void load(runtimeTargetForOwnerEnvironment(environmentId)).then((snapshot) => {
      if (current) {
        // a failed reload (e.g. a reconnect flap) keeps the controls that already loaded
        setLoaded((prev) =>
          snapshot.defaults === undefined && prev?.ownerHostId === ownerHostId
            ? prev
            : { ownerHostId, snapshot }
        )
      }
    })
    return () => {
      current = false
    }
  }, [available, connected, environmentId, load, ownerHostId])

  const snapshot = available && loaded?.ownerHostId === ownerHostId ? loaded.snapshot : null
  return {
    loading: available && !snapshot,
    unavailable: snapshot?.defaults === undefined,
    defaults: snapshot?.defaults ? (defaults ?? snapshot.defaults) : undefined,
    sourceDefaultsSupported: snapshot?.sourceDefaultsSupported ?? false
  }
}
