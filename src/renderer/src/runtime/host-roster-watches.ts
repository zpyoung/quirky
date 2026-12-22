import {
  hostAnnouncesRosterChanges,
  watchHostRosterRevision
} from '@/lib/plugin-agent-roster-watch'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import {
  hostIsConnected,
  hostRetryDelayMs,
  markHostStructuredAgentsMissed,
  noteHostStructuredAgentsRevision
} from './host-structured-agents'

type RosterWatch = {
  runtimeId: string | null
  target: RuntimeClientTarget
  capabilities: readonly string[]
  /** Streams lost since one last answered. */
  losses: number
  /** Closes the open stream; null while there is none. */
  stop: (() => void) | null
  retry?: ReturnType<typeof setTimeout>
}

export type HostRosterWatches = {
  follow(
    executionHostId: string,
    target: RuntimeClientTarget,
    capabilities: readonly string[],
    runtimeId: string | null
  ): void
  retain(executionHostIds: ReadonlySet<string>): void
  dispose(): void
}

function open(executionHostId: string, watch: RosterWatch): void {
  let missed = watch.losses > 0
  watch.stop = watchHostRosterRevision(
    watch.target,
    (revision) => {
      watch.losses = 0
      if (missed) {
        missed = false
        markHostStructuredAgentsMissed(executionHostId, watch.runtimeId)
      }
      void noteHostStructuredAgentsRevision(
        executionHostId,
        watch.capabilities,
        watch.runtimeId,
        revision
      )
    },
    () => {
      watch.stop = null
      watch.losses += 1
      watch.retry = setTimeout(() => {
        watch.retry = undefined
        // Out of contact it stays closed, until a status change finds the host again.
        if (hostIsConnected(executionHostId, watch.runtimeId)) {
          open(executionHostId, watch)
        }
      }, hostRetryDelayMs(watch.losses))
    }
  )
}

/** One roster stream per host runtime that announces changes, reopened with backoff when lost. */
export function createHostRosterWatches(): HostRosterWatches {
  const watches = new Map<string, RosterWatch>()
  let disposed = false
  const end = (executionHostId: string): void => {
    const watch = watches.get(executionHostId)
    clearTimeout(watch?.retry)
    watch?.stop?.()
    watches.delete(executionHostId)
  }
  return {
    follow(executionHostId, target, capabilities, runtimeId) {
      // The local host's capabilities can land after the sync was disposed.
      if (disposed) {
        return
      }
      if (!hostAnnouncesRosterChanges(capabilities)) {
        end(executionHostId)
        return
      }
      const held = watches.get(executionHostId)
      if (held?.runtimeId === runtimeId) {
        if (!held.stop && held.retry === undefined && hostIsConnected(executionHostId, runtimeId)) {
          open(executionHostId, held)
        }
        return
      }
      end(executionHostId)
      const watch = { runtimeId, target, capabilities, losses: 0, stop: null }
      watches.set(executionHostId, watch)
      open(executionHostId, watch)
    },
    retain(executionHostIds) {
      for (const executionHostId of watches.keys()) {
        if (!executionHostIds.has(executionHostId)) {
          end(executionHostId)
        }
      }
    },
    dispose() {
      disposed = true
      for (const executionHostId of watches.keys()) {
        end(executionHostId)
      }
    }
  }
}
