import { useEffect } from 'react'
import { LOCAL_EXECUTION_HOST_ID, toRuntimeExecutionHostId } from '../../../shared/execution-host'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '../../../shared/runtime-host-status'
import {
  hostAnnouncesRosterChanges,
  watchHostRosterRevision
} from '@/lib/plugin-agent-roster-watch'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import {
  loadHostStructuredAgents,
  noteHostStructuredAgentsRevision,
  readHostStructuredAgentsForRuntime,
  retainHostStructuredAgents
} from './host-structured-agents'
import {
  ensureLocalRuntimeCapabilities,
  subscribeLocalRuntimeCapabilitiesKnown
} from './local-runtime-capabilities'
import { localStructuredChatsInUse } from './local-structured-chats'

type RosterWatches = Map<string, { runtimeId: string | null; stop: () => void }>

/** One roster stream per host runtime that announces changes; a lost one reopens on the next
 *  status change. */
function watchRoster(
  watches: RosterWatches,
  executionHostId: string,
  target: RuntimeClientTarget,
  capabilities: readonly string[],
  runtimeId: string | null
): void {
  if (!hostAnnouncesRosterChanges(capabilities)) {
    return
  }
  const held = watches.get(executionHostId)
  if (held?.runtimeId === runtimeId) {
    return
  }
  held?.stop()
  const stop = watchHostRosterRevision(
    target,
    (revision) =>
      void noteHostStructuredAgentsRevision(executionHostId, capabilities, runtimeId, revision),
    () => watches.delete(executionHostId)
  )
  watches.set(executionHostId, { runtimeId, stop })
}

async function syncLocalHost(watches: RosterWatches): Promise<void> {
  if (!(await localStructuredChatsInUse())) {
    return
  }
  void useAppStore.getState().ensureNativeDetectedAgents()
  const capabilities = await ensureLocalRuntimeCapabilities()
  if (capabilities) {
    watchRoster(watches, LOCAL_EXECUTION_HOST_ID, { kind: 'local' }, capabilities, null)
  }
  await loadHostStructuredAgents(LOCAL_EXECUTION_HOST_ID, capabilities, null)
}

function syncPairedHosts(
  statuses: AppState['runtimeStatusByEnvironmentId'],
  watches: RosterWatches
): void {
  const hostIds = new Set<string>([LOCAL_EXECUTION_HOST_ID])
  for (const [environmentId, entry] of statuses) {
    const executionHostId = toRuntimeExecutionHostId(environmentId)
    hostIds.add(executionHostId)
    const status = lastVerifiedRuntimeStatus(entry)
    if (status) {
      const { capabilities = [], runtimeId } = status
      void loadHostStructuredAgents(executionHostId, capabilities, runtimeId)
      watchRoster(
        watches,
        executionHostId,
        { kind: 'environment', environmentId },
        capabilities,
        runtimeId
      )
    }
  }
  for (const [executionHostId, watch] of watches) {
    if (!hostIds.has(executionHostId)) {
      watch.stop()
      watches.delete(executionHostId)
    }
  }
  retainHostStructuredAgents(hostIds)
}

/** Reads each host's registered agents once its status says it publishes them, again when a
 *  paired host's runtime changes, and again when a host announces a changed roster. The local host
 *  is read at startup and whenever its capabilities land, so a read made before they were known is
 *  made again. Returns the unsubscribe. */
export function installHostStructuredAgentsSync(): () => void {
  const watches: RosterWatches = new Map()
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
    watches.forEach((watch) => watch.stop())
    watches.clear()
  }
}

export function useHostStructuredAgentsSync(): void {
  useEffect(() => installHostStructuredAgentsSync(), [])
}
