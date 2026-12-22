import { useEffect } from 'react'
import { LOCAL_EXECUTION_HOST_ID, toRuntimeExecutionHostId } from '../../../shared/execution-host'
import { lastVerifiedRuntimeStatus } from '../../../shared/runtime-host-status'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { createHostRosterWatches, type HostRosterWatches } from './host-roster-watches'
import {
  loadHostStructuredAgents,
  readHostStructuredAgentsForRuntime,
  retainHostStructuredAgents
} from './host-structured-agents'
import {
  ensureLocalRuntimeCapabilities,
  subscribeLocalRuntimeCapabilitiesKnown
} from './local-runtime-capabilities'
import { localStructuredChatsInUse } from './local-structured-chats'

async function syncLocalHost(watches: HostRosterWatches): Promise<void> {
  if (!(await localStructuredChatsInUse())) {
    return
  }
  void useAppStore.getState().ensureNativeDetectedAgents()
  const capabilities = await ensureLocalRuntimeCapabilities()
  if (capabilities) {
    watches.follow(LOCAL_EXECUTION_HOST_ID, { kind: 'local' }, capabilities, null)
  }
  await loadHostStructuredAgents(LOCAL_EXECUTION_HOST_ID, capabilities, null)
}

function syncPairedHosts(
  statuses: AppState['runtimeStatusByEnvironmentId'],
  watches: HostRosterWatches
): void {
  const hostIds = new Set<string>([LOCAL_EXECUTION_HOST_ID])
  for (const [environmentId, entry] of statuses) {
    const executionHostId = toRuntimeExecutionHostId(environmentId)
    hostIds.add(executionHostId)
    const status = lastVerifiedRuntimeStatus(entry)
    if (status) {
      const { capabilities = [], runtimeId } = status
      void loadHostStructuredAgents(executionHostId, capabilities, runtimeId)
      watches.follow(
        executionHostId,
        { kind: 'environment', environmentId },
        capabilities,
        runtimeId
      )
    }
  }
  watches.retain(hostIds)
  retainHostStructuredAgents(hostIds)
}

/** Reads each host's registered agents once its status says it publishes them, again when a
 *  paired host's runtime changes, and again when a host announces a changed roster. The local host
 *  is read at startup and whenever its capabilities land, so a read made before they were known is
 *  made again. Returns the unsubscribe. */
export function installHostStructuredAgentsSync(): () => void {
  const watches = createHostRosterWatches()
  void syncLocalHost(watches)
  syncPairedHosts(useAppStore.getState().runtimeStatusByEnvironmentId, watches)
  const stopLocal = subscribeLocalRuntimeCapabilitiesKnown(() => {
    if (!readHostStructuredAgentsForRuntime(LOCAL_EXECUTION_HOST_ID, null)) {
      void syncLocalHost(watches)
    }
  })
  const stopStore = useAppStore.subscribe((state, previousState) => {
    if (state.runtimeStatusByEnvironmentId !== previousState.runtimeStatusByEnvironmentId) {
      syncPairedHosts(state.runtimeStatusByEnvironmentId, watches)
    }
  })
  return () => {
    stopLocal()
    stopStore()
    watches.dispose()
  }
}

export function useHostStructuredAgentsSync(): void {
  useEffect(() => installHostStructuredAgentsSync(), [])
}
