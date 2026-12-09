// Tells each host which of its workspaces hold this window's unsaved edits, so its cleanup keeps them.
import { useEffect } from 'react'
import { errorMessage } from '../../../shared/error-message'
import { hasRuntimeRpcErrorCode } from '../../../shared/runtime-rpc-error-code'
import { createNonSecureContextUuid } from '../../../shared/non-secure-context-uuid'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { getRuntimeTargetForFileOwner } from '@/lib/file-owner-runtime-target'
import { callRuntimeRpc } from './runtime-rpc-client'
import { subscribeRuntimeHostContactRegained } from './runtime-host-contact-regained'

// This app's runtime; environment ids are UUIDs, so it can't collide with one.
const LOCAL_HOST = '\0local'
const UNKNOWN = '\0unknown'
const REPORTER_ID_KEY = 'quirky.workspaceCleanup.unsavedEditorReporterId'

function hostTarget(host: string): RuntimeClientTarget {
  return host === LOCAL_HOST ? { kind: 'local' } : { kind: 'environment', environmentId: host }
}

function unsavedWorktreeIdsByHost(state: AppState): Map<string, string[]> {
  const byHost = new Map<string, Set<string>>()
  for (const file of state.openFiles) {
    // An empty id names no workspace, and the host would reject the whole list for it.
    if ((!file.isDirty && state.editorDrafts[file.id] === undefined) || !file.worktreeId) {
      continue
    }
    const target = getRuntimeTargetForFileOwner(state, file.worktreeId, file.runtimeEnvironmentId)
    const host =
      target?.kind === 'environment'
        ? target.environmentId
        : target?.kind === 'local'
          ? LOCAL_HOST
          : null
    if (host !== null) {
      const ids = byHost.get(host) ?? new Set<string>()
      ids.add(file.worktreeId)
      byHost.set(host, ids)
    }
  }
  return new Map([...byHost].map(([host, ids]) => [host, [...ids].sort()]))
}

// Windows share main's control socket; a per-window id keeps one window's report from replacing another's.
function windowReporterId(): string {
  try {
    const existing = window.sessionStorage.getItem(REPORTER_ID_KEY)
    if (existing) {
      return existing
    }
    const created = createNonSecureContextUuid()
    window.sessionStorage.setItem(REPORTER_ID_KEY, created)
    return created
  } catch {
    return createNonSecureContextUuid()
  }
}

/** Reports changes per host, and again whenever contact with it is regained: a host drops a closed socket's report. */
export function installUnsavedEditorHostReport(): () => void {
  const reporterId = windowReporterId()
  const sent = new Map<string, string>()
  const unsupported = new Set<string>()
  const stopWatches = new Map<string, () => void>()
  // One report in flight per host, so an older list can never land after a newer one.
  const inFlight = new Set<string>()
  let disposed = false

  const syncHosts = (hosts: Iterable<string>): void => {
    const reports = unsavedWorktreeIdsByHost(useAppStore.getState())
    for (const host of hosts) {
      const worktreeIds = reports.get(host) ?? []
      const signature = worktreeIds.join('\n')
      if (inFlight.has(host) || unsupported.has(host) || sent.get(host) === signature) {
        continue
      }
      watch(host)
      sent.set(host, signature)
      inFlight.add(host)
      callRuntimeRpc(hostTarget(host), 'workspaceCleanup.reportUnsavedEditors', {
        worktreeIds,
        reporterId
      })
        .catch((error: unknown) => {
          if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
            // A host from before automatic cleanup removes nothing on its own.
            unsupported.add(host)
            return
          }
          console.warn(
            '[workspace-cleanup] a host did not take the unsaved-editor report:',
            errorMessage(error)
          )
        })
        .finally(() => {
          inFlight.delete(host)
          // Edits made while it was in flight go out now, as the latest list only.
          if (!disposed) {
            syncHosts([host])
          }
        })
    }
  }
  const sync = (): void =>
    syncHosts(new Set([...sent.keys(), ...unsavedWorktreeIdsByHost(useAppStore.getState()).keys()]))

  const watch = (environmentId: string): void => {
    if (environmentId === LOCAL_HOST || stopWatches.has(environmentId)) {
      return
    }
    stopWatches.set(
      environmentId,
      subscribeRuntimeHostContactRegained(environmentId, () => {
        // Unknown, not absent: an empty list must still go out to clear what the host holds.
        sent.set(environmentId, UNKNOWN)
        unsupported.delete(environmentId)
        syncHosts([environmentId])
      })
    )
  }

  sent.set(LOCAL_HOST, UNKNOWN)
  sync()
  const stopStore = useAppStore.subscribe((state, previous) => {
    if (
      state.openFiles !== previous.openFiles ||
      state.editorDrafts !== previous.editorDrafts ||
      state.runtimeEnvironments !== previous.runtimeEnvironments
    ) {
      sync()
    }
  })
  return () => {
    disposed = true
    stopStore()
    for (const stop of stopWatches.values()) {
      stop()
    }
  }
}

export function useUnsavedEditorHostReport(): void {
  useEffect(() => installUnsavedEditorHostReport(), [])
}
