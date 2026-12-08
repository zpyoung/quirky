import { waitForPromiseWithSignal } from '../../../shared/abort-signal-reason'
import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import type { AgentSessionRewindCheckpointAvailability } from '../../../shared/agent-session-rewind'
import type { AgentSessionRewindReason } from '../../../shared/agent-session-rewind'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../agent-session-wire/structured-agent-session-host-types'
import { hostStructuredAgentSessionCurrentWork } from '../agent-session-wire/structured-agent-session-host-current-work'
import { providerItemIdOf } from '../agent-session-wire/structured-rewind-cut'
import { rewindCheckpointStorage } from './rewind-checkpoint-storage'
import { RewindCheckpointService, type RewindFileRestoreOutcome } from './rewind-checkpoint-service'
import {
  ACTIVE_RESTORE_SCOPE_TIMEOUT_MS,
  createRestoreFenceDeadline,
  normalizeWorkspaceWslDistro,
  resolveWorkspaceScope,
  WorkspaceRestoreWaitTimeoutError,
  workspaceScopesOverlap,
  type WorkspaceScope
} from './rewind-checkpoint-workspace-scope'

export type StructuredAgentSessionRewindCheckpoints = {
  captureTurnBaseline: (
    sessionId: string,
    clientMessageId: string,
    signal?: AbortSignal,
    skipSnapshot?: boolean
  ) => Promise<void>
  checkRewindCheckpoint: (
    sessionId: string,
    itemId: string,
    signal?: AbortSignal
  ) => Promise<AgentSessionRewindCheckpointAvailability>
  preflightRestoreForRewind: (
    sessionId: string,
    itemId: string
  ) => Promise<AgentSessionRewindReason | null>
  restoreForRewind: (
    sessionId: string,
    itemId: string,
    operationId: string
  ) => Promise<RewindFileRestoreOutcome>
  pruneAfterRewind: (sessionId: string, removedItemIds: readonly string[]) => Promise<void>
  /** Drops the checkpoints of the messages a rewind removed: its target and every later one. A
   *  target whose files failed to restore keeps its checkpoint so the rewind can be retried. */
  pruneRewound: (sessionId: string, targetItemId: string, keepTarget: boolean) => Promise<void>
  deleteSessionCheckpoints: (sessionId: string) => Promise<void>
}

export function createStructuredAgentSessionRewindCheckpoints(
  readHost: () => {
    deps: StructuredAgentSessionHostDeps
    sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
    conversationDelivery?: { loop: { isRunning: (id: string) => boolean } }
    runtimeState: {
      startFlights?: { has: (id: string) => boolean }
    }
    clientDelivery: { childWorkOpen: (id: string) => boolean }
    now: () => number
  }
): StructuredAgentSessionRewindCheckpoints {
  let service: RewindCheckpointService | null = null
  const getService = (): RewindCheckpointService => {
    if (!service) {
      const { deps, sessions, now } = readHost()
      service = new RewindCheckpointService(
        rewindCheckpointStorage(deps.journalDatabase, (sessionId, itemId) => {
          const journal = sessions.get(sessionId)?.journal
          const providerItemId = journal ? providerItemIdOf(journal, itemId) : itemId
          return providerItemId === itemId ? null : providerItemId
        }),
        deps.logger,
        now
      )
    }
    return service
  }

  const resolveSessionDirectory = async (
    sessionId: string,
    signal?: AbortSignal,
    failClosedOnRestoreTimeout = false
  ): Promise<{ cwd: string; wslDistro: string | null } | null> => {
    if (signal?.aborted) {
      return null
    }
    const { deps } = readHost()
    const record = deps.store.getRecord(sessionId)
    if (!record) {
      return null
    }
    const wslDistro = record.location.wslDistro ?? null
    if (record.launchDirectory) {
      return { cwd: record.launchDirectory, wslDistro }
    }
    if (!deps.resolveWorkspacePath) {
      return null
    }
    const deadline = failClosedOnRestoreTimeout
      ? createRestoreFenceDeadline(signal, ACTIVE_RESTORE_SCOPE_TIMEOUT_MS)
      : null
    try {
      const resolved = deps.resolveWorkspacePath(record.location.workspaceId)
      const waitSignal = deadline?.signal ?? signal
      const cwd = await (waitSignal ? waitForPromiseWithSignal(resolved, waitSignal) : resolved)
      return cwd ? { cwd, wslDistro } : null
    } catch {
      if (deadline?.timedOut() && !signal?.aborted && service?.hasActiveRestore(sessionId)) {
        throw new WorkspaceRestoreWaitTimeoutError()
      }
      return null
    } finally {
      deadline?.cleanup()
    }
  }

  const isWorkspaceBusy = async (
    cwd: string,
    wslDistro: string | null,
    excludingSessionId: string,
    signal?: AbortSignal
  ): Promise<boolean> => {
    if (signal?.aborted) {
      return false
    }
    const { deps, sessions, conversationDelivery, runtimeState, clientDelivery } = readHost()
    const targetRecord = deps.store.getRecord(excludingSessionId)
    const targetWorkspaceId = targetRecord?.location.workspaceId
    const targetDistro = normalizeWorkspaceWslDistro(cwd, wslDistro)
    let targetScope: WorkspaceScope | null = null
    const candidateSessionIds = new Set<string>(sessions.keys())
    for (const otherId of candidateSessionIds) {
      if (signal?.aborted) {
        return false
      }
      if (otherId === excludingSessionId) {
        continue
      }
      const otherRecord = deps.store.getRecord(otherId)
      if (!otherRecord) {
        continue
      }
      // Filter directory overlap BEFORE querying journal current work so unrelated chats pay zero reads.
      let overlaps =
        targetWorkspaceId !== undefined && otherRecord.location.workspaceId === targetWorkspaceId
      if (!overlaps) {
        const otherDir = await resolveSessionDirectory(otherId, signal)
        if (!otherDir) {
          continue
        }
        if (normalizeWorkspaceWslDistro(otherDir.cwd, otherDir.wslDistro) !== targetDistro) {
          continue
        }
        if (otherDir.cwd === cwd) {
          overlaps = true
        } else {
          targetScope ??= await resolveWorkspaceScope(cwd, wslDistro, {
            resolveWslTopLevel: true,
            resolveWslRealPath: true,
            ...(signal ? { signal } : {})
          })
          const otherScope = await resolveWorkspaceScope(otherDir.cwd, otherDir.wslDistro, {
            resolveWslRealPath: true,
            ...(signal ? { signal } : {})
          })
          overlaps = workspaceScopesOverlap(targetScope, otherScope)
        }
      }
      if (!overlaps) {
        continue
      }
      const active =
        (runtimeState.startFlights?.has(otherId) ?? false) ||
        (conversationDelivery?.loop.isRunning(otherId) ?? false) ||
        clientDelivery.childWorkOpen(otherId) ||
        hostStructuredAgentSessionCurrentWork(
          { store: deps.store, sessions },
          otherId
        )?.working() === true
      if (active) {
        return true
      }
    }
    return false
  }

  return {
    captureTurnBaseline: async (sessionId, clientMessageId, signal, skipSnapshot) => {
      const { deps } = readHost()
      const record = deps.store.getRecord(sessionId)
      const shouldCapture =
        skipSnapshot !== true &&
        Boolean(record && deps.agents.registration(record.provider)?.definition.capabilities.rewind)
      const workspaceId = record?.location.workspaceId
      if (!shouldCapture) {
        if (service?.hasActiveRestore(sessionId)) {
          const dir = await resolveSessionDirectory(sessionId, signal, true)
          if (signal?.aborted) {
            return
          }
          await service.waitForWorkspaceRestore(
            dir?.cwd ?? null,
            dir?.wslDistro ?? null,
            signal,
            sessionId,
            workspaceId
          )
        }
        return
      }
      const dir = await resolveSessionDirectory(
        sessionId,
        signal,
        Boolean(service?.hasActiveRestore(sessionId))
      )
      if (signal?.aborted) {
        return
      }
      if (!dir) {
        if (service?.hasActiveRestore(sessionId) && workspaceId !== undefined) {
          await service.waitForWorkspaceRestore(null, null, signal, sessionId, workspaceId)
        }
        return
      }
      await getService().captureTurnBaseline({
        sessionId,
        itemId: agentJournalSubmissionKey(clientMessageId),
        cwd: dir.cwd,
        wslDistro: dir.wslDistro,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        signal
      })
    },
    checkRewindCheckpoint: (sessionId, itemId, signal) =>
      getService().checkRewindCheckpoint({ sessionId, itemId, isWorkspaceBusy, signal }),
    preflightRestoreForRewind: (sessionId, itemId) =>
      getService().preflightRestoreForRewind({ sessionId, itemId, isWorkspaceBusy }),
    restoreForRewind: (sessionId, itemId, operationId) => {
      const workspaceId = readHost().deps.store.getRecord(sessionId)?.location.workspaceId
      return getService().restoreForRewind({
        sessionId,
        itemId,
        operationId,
        ...(workspaceId !== undefined ? { workspaceId } : {}),
        isWorkspaceBusy
      })
    },
    pruneAfterRewind: (sessionId, removedItemIds) =>
      getService().pruneAfterRewind(sessionId, removedItemIds),
    pruneRewound: async (sessionId, targetItemId, keepTarget) => {
      const storage = getService().storage
      const target = await storage.read({ kind: 'lookup', sessionId, itemId: targetItemId })
      if (!target) {
        return
      }
      const rewound = (await storage.read({ kind: 'list-session', sessionId }))
        .filter((row) => row.capturedAt >= target.capturedAt)
        .filter((row) => !(keepTarget && row.itemId === target.itemId))
        .map((row) => row.itemId)
      if (rewound.length > 0) {
        await getService().pruneAfterRewind(sessionId, rewound)
      }
    },
    deleteSessionCheckpoints: (sessionId) => getService().deleteSessionCheckpoints(sessionId)
  }
}
