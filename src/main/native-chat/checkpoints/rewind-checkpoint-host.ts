import { waitForPromiseWithSignal } from '../../../shared/abort-signal-reason'
import { agentJournalSubmissionKey } from '../../../shared/agent-session-journal-item-key'
import type { AgentSessionRewindCheckpointAvailability } from '../../../shared/agent-session-rewind'
import type { TurnChangesWriter } from '../../../shared/turn-changes-review'
import { expireJournalRewindUndo } from '../agent-session-journal/journal-rewind-undo'
import { isRewindUndoItemId } from './rewind-checkpoint-schema'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../agent-session-wire/structured-agent-session-host-types'
import { hostStructuredAgentSessionCurrentWork } from '../agent-session-wire/structured-agent-session-host-current-work'
import { providerItemIdOf } from '../agent-session-wire/structured-rewind-cut'
import { rewindCheckpointStorage } from './rewind-checkpoint-storage'
import {
  RewindCheckpointService,
  type RewindFileRestoreOutcome,
  type RewindFileUndoOptions
} from './rewind-checkpoint-service'
import {
  ACTIVE_RESTORE_SCOPE_TIMEOUT_MS,
  createRestoreFenceDeadline,
  resolveWorkspaceScope,
  WorkspaceRestoreWaitTimeoutError,
  workspaceScopesOverlap,
  type WorkspaceScope
} from './rewind-checkpoint-workspace-scope'

// Long enough for any dispatch to open its turn, after which current work reports the send.
const IN_FLIGHT_SEND_TTL_MS = 120_000

export type StructuredAgentSessionRewindCheckpoints = {
  /** Resolves with a release the caller runs once its send has reached the agent or failed; until
   *  then a file restore of an overlapping workspace counts the send as busy work. */
  captureTurnBaseline: (
    sessionId: string,
    clientMessageId: string,
    signal?: AbortSignal,
    skipSnapshot?: boolean
  ) => Promise<() => void>
  checkRewindCheckpoint: (
    sessionId: string,
    itemId: string,
    signal?: AbortSignal
  ) => Promise<AgentSessionRewindCheckpointAvailability>
  restoreForRewind: (
    sessionId: string,
    itemId: string,
    operationId: string
  ) => Promise<RewindFileRestoreOutcome>
  undoRewindFiles: (
    sessionId: string,
    options?: RewindFileUndoOptions
  ) => Promise<RewindFileRestoreOutcome>
  pruneAfterRewind: (sessionId: string, removedItemIds: readonly string[]) => Promise<void>
  rewoundCheckpointIds: (sessionId: string, targetItemId: string) => Promise<string[]>
  drainDeletingCheckpoints: () => Promise<void>
  deleteSessionCheckpoints: (sessionId: string) => Promise<void>
  /** Runs `task` as a file restore of `cwd`: overlapping restores wait their turn, and no send in
   *  it reaches an agent until the task settles. */
  runWithWorkspaceRestoreFence: <T>(
    sessionId: string,
    cwd: string,
    task: () => Promise<T>
  ) => Promise<T>
  /** The other chats and terminal agents working in `cwd` right now, by name. */
  listActiveWriters: (cwd: string, excludingSessionId: string) => Promise<TurnChangesWriter[]>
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
  }
): StructuredAgentSessionRewindCheckpoints {
  let service: RewindCheckpointService | null = null
  const inFlightSends = new Map<string, number>()
  const holdSend = (sessionId: string): (() => void) => {
    inFlightSends.set(sessionId, (inFlightSends.get(sessionId) ?? 0) + 1)
    let held = true
    const release = () => {
      if (!held) {
        return
      }
      held = false
      clearTimeout(timer)
      const left = (inFlightSends.get(sessionId) ?? 1) - 1
      if (left > 0) {
        inFlightSends.set(sessionId, left)
      } else {
        inFlightSends.delete(sessionId)
      }
    }
    const timer = setTimeout(release, IN_FLIGHT_SEND_TTL_MS)
    timer.unref?.()
    return release
  }
  const getService = (): RewindCheckpointService => {
    if (!service) {
      const { deps, sessions } = readHost()
      const now = () => deps.now?.() ?? Date.now()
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
  ): Promise<{ cwd: string } | null> => {
    if (signal?.aborted) {
      return null
    }
    const { deps } = readHost()
    const record = deps.store.getRecord(sessionId)
    if (!record) {
      return null
    }
    if (record.launchDirectory) {
      return { cwd: record.launchDirectory }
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
      return cwd ? { cwd } : null
    } catch {
      if (deadline?.timedOut() && !signal?.aborted && getService().hasActiveRestore(sessionId)) {
        throw new WorkspaceRestoreWaitTimeoutError()
      }
      return null
    } finally {
      deadline?.cleanup()
    }
  }

  /** Every other chat working in a folder that overlaps `cwd`; ends early once `signal` aborts. */
  async function* workingChats(
    cwd: string,
    excludingSessionId: string,
    signal?: AbortSignal
  ): AsyncGenerator<string> {
    const { deps, sessions, conversationDelivery, runtimeState, clientDelivery } = readHost()
    const targetRecord = deps.store.getRecord(excludingSessionId)
    const targetWorkspaceId = targetRecord?.location.workspaceId
    let targetScope: WorkspaceScope | null = null
    const candidateSessionIds = new Set<string>([...sessions.keys(), ...inFlightSends.keys()])
    for (const otherId of candidateSessionIds) {
      if (signal?.aborted) {
        return
      }
      if (otherId === excludingSessionId) {
        continue
      }
      const otherRecord = deps.store.getRecord(otherId)
      // A delegated task only reads the workspace, or writes to its own copy.
      if (!otherRecord || otherRecord.peerOf?.task) {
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
        if (otherDir.cwd === cwd) {
          overlaps = true
        } else {
          const scopeOptions = signal ? { signal } : {}
          targetScope ??= await resolveWorkspaceScope(cwd, scopeOptions)
          const otherScope = await resolveWorkspaceScope(otherDir.cwd, scopeOptions)
          overlaps = workspaceScopesOverlap(targetScope, otherScope)
        }
      }
      if (!overlaps) {
        continue
      }
      const active =
        inFlightSends.has(otherId) ||
        (runtimeState.startFlights?.has(otherId) ?? false) ||
        (conversationDelivery?.loop.isRunning(otherId) ?? false) ||
        clientDelivery.childWorkOpen(otherId) ||
        hostStructuredAgentSessionCurrentWork(
          { store: deps.store, sessions },
          otherId
        )?.working() === true
      if (active) {
        yield otherId
      }
    }
  }

  // A terminal agent edits the same files as the chat it shares a workspace with.
  const terminalAgentWorking = async (sessionId: string): Promise<boolean> => {
    const { deps } = readHost()
    const workspaceId = deps.store.getRecord(sessionId)?.location.workspaceId
    return workspaceId !== undefined
      ? ((await deps.hasWorkingTerminalAgent?.(workspaceId).catch(() => false)) ?? false)
      : false
  }

  const isWorkspaceBusy = async (
    cwd: string,
    excludingSessionId: string,
    signal?: AbortSignal
  ): Promise<boolean> => {
    if (signal?.aborted) {
      return false
    }
    for await (const _working of workingChats(cwd, excludingSessionId, signal)) {
      return true
    }
    return !signal?.aborted && (await terminalAgentWorking(excludingSessionId))
  }

  const listActiveWriters = async (
    cwd: string,
    excludingSessionId: string
  ): Promise<TurnChangesWriter[]> => {
    const writers: TurnChangesWriter[] = []
    for await (const sessionId of workingChats(cwd, excludingSessionId)) {
      const name = readHost().deps.store.getRecord(sessionId)?.conversationName
      writers.push({ kind: 'chat', name: name ?? 'Another chat' })
    }
    if (await terminalAgentWorking(excludingSessionId)) {
      writers.push({ kind: 'terminal-agent', name: 'Terminal agent' })
    }
    return writers
  }

  const captureTurnBaseline = async (
    sessionId: string,
    clientMessageId: string,
    signal: AbortSignal | undefined,
    skipSnapshot: boolean | undefined
  ): Promise<void> => {
    const { deps } = readHost()
    const record = deps.store.getRecord(sessionId)
    const shouldCapture =
      skipSnapshot !== true &&
      Boolean(record && deps.agents.registration(record.provider)?.definition.capabilities.rewind)
    const workspaceId = record?.location.workspaceId
    // Loops restores on the same fence, so one can run before this host ever kept a checkpoint
    const checkpoints = getService()
    if (!shouldCapture) {
      if (checkpoints.hasActiveRestore(sessionId)) {
        const dir = await resolveSessionDirectory(sessionId, signal, true)
        if (signal?.aborted) {
          return
        }
        await checkpoints.waitForWorkspaceRestore(dir?.cwd ?? null, signal, sessionId, workspaceId)
      }
      return
    }
    const dir = await resolveSessionDirectory(
      sessionId,
      signal,
      checkpoints.hasActiveRestore(sessionId)
    )
    if (signal?.aborted) {
      return
    }
    if (!dir) {
      if (checkpoints.hasActiveRestore(sessionId) && workspaceId !== undefined) {
        await checkpoints.waitForWorkspaceRestore(null, signal, sessionId, workspaceId)
      }
      return
    }
    if (!deps.journalDatabase.readOnly && !deps.journalDatabase.isClosed) {
      expireJournalRewindUndo(deps.journalDatabase, sessionId)
    }
    await checkpoints.captureTurnBaseline({
      sessionId,
      itemId: agentJournalSubmissionKey(clientMessageId),
      cwd: dir.cwd,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      signal
    })
  }

  return {
    listActiveWriters,
    captureTurnBaseline: async (sessionId, clientMessageId, signal, skipSnapshot) => {
      // Held before the fence wait, so no restore can start between the wait and the dispatch.
      const release = holdSend(sessionId)
      try {
        await captureTurnBaseline(sessionId, clientMessageId, signal, skipSnapshot)
      } catch (error) {
        release()
        throw error
      }
      return release
    },
    checkRewindCheckpoint: (sessionId, itemId, signal) =>
      getService().checkRewindCheckpoint({ sessionId, itemId, isWorkspaceBusy, signal }),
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
    undoRewindFiles: (sessionId, options) => {
      const workspaceId = readHost().deps.store.getRecord(sessionId)?.location.workspaceId
      return getService().undoRewindFiles(
        {
          sessionId,
          ...(workspaceId !== undefined ? { workspaceId } : {}),
          isWorkspaceBusy
        },
        options
      )
    },
    pruneAfterRewind: (sessionId, removedItemIds) =>
      getService().pruneAfterRewind(sessionId, removedItemIds),
    rewoundCheckpointIds: async (sessionId, targetItemId) => {
      const storage = getService().storage
      const target = await storage.read({ kind: 'lookup', sessionId, itemId: targetItemId })
      if (!target) {
        return []
      }
      return (await storage.read({ kind: 'list-session', sessionId }))
        .filter((row) => row.capturedAt >= target.capturedAt && !isRewindUndoItemId(row.itemId))
        .map((row) => row.itemId)
    },
    runWithWorkspaceRestoreFence: (sessionId, cwd, task) => {
      const workspaceId = readHost().deps.store.getRecord(sessionId)?.location.workspaceId
      // no session owns the fence, so this chat's own sends wait too
      return getService().runWorkspaceRestore(
        cwd,
        task,
        workspaceId !== undefined ? { workspaceId } : {}
      )
    },
    drainDeletingCheckpoints: () => getService().drainDeletingCheckpoints(),
    deleteSessionCheckpoints: (sessionId) => getService().deleteSessionCheckpoints(sessionId)
  }
}
