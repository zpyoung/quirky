// How a conversation is reached, closed and swept — the host's lifetime rules in one place.
//
// A conversation is reached only through `conversation`, which opens it at rest and starts no
// agent. It closes when its tab closes or the idle sweep finds its handle is only a cache. Every
// public entry point here takes the session's serialize once and calls the under-serialize forms,
// because the queue is not reentrant.

import {
  AgentSessionRefusalError,
  agentSessionRefusalError,
  type AgentSessionWireRefusal
} from '../../../shared/agent-session-wire-refusals'
import { isLimitedAgentSession } from '../../../shared/agent-session-launch-bounds'
import { agentSessionLeaseIsReleased } from '../../../shared/agent-session-lease-adjudication'
import { createJournalOpenReadRefusals } from '../agent-session-journal/journal-open-failure'
import type { StructuredAgentSessionConversations } from './structured-agent-session-conversations'
import { releaseLeaseOfEndedStructuredAgentSessionChild } from './structured-agent-session-child-close'
import {
  holdClosedStructuredAgentSessionSends,
  closeStructuredAgentSessionConversationUnderSerialize,
  parkRelayAdoptionUnderSerialize,
  stopStructuredAgentSessionAgentUnderSerialize,
  type StructuredAgentSessionCloseCause,
  type StructuredAgentSessionLifetimeContext,
  type StructuredAgentSessionStopEnding
} from './structured-agent-session-host-lifetime'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChildIdentity
} from './structured-agent-session-host-types'
import { StructuredAgentSessionIdleSweep } from './structured-agent-session-idle-sweep'
import { AGENT_SESSION_NOT_ATTACHED } from './structured-agent-session-mutation-admission'
import { deferredStructuredAgentSessionLogger } from './structured-agent-session-logger'
import { sameProviderChild } from './structured-agent-session-provider-child'
import type { ExecutionHostId } from '../../../shared/execution-host'
import {
  stopWorkspaceSleepChat,
  workspaceSleepStartAborts,
  type WorkspaceSleepCloseResult
} from './structured-agent-session-workspace-sleep-stop'
import type { StructuredAgentSessionExpiredStartup } from './structured-agent-session-startup-attempt'
import {
  providerStartupFailureFact,
  structuredAgentSessionStartFailure
} from './structured-agent-session-failure-text'
import { recordStructuredAgentSessionStartFailure } from './structured-agent-session-start-failure-row'
import { structuredAgentSessionFailureWordsContext } from './structured-agent-session-send-preparation'
import { AgentSessionRelayAdoptionError } from './structured-agent-session-acquisition-errors'
import { restorableAgentSessionRelay } from '../../../shared/agent-session-record'

export type StructuredAgentSessionConversationLifetime = ReturnType<
  typeof createStructuredAgentSessionConversationLifetime
>

export function createStructuredAgentSessionConversationLifetime(host: {
  /** Resolved per call: the host's collaborators are assigned after this is built. */
  context: () => StructuredAgentSessionLifetimeContext
  sessions: StructuredAgentSessionConversations
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  /** PR 1's one open function, for a caller inside the session's serialize. */
  open: (sessionId: string) => Promise<StructuredAgentSessionHostSession | null>
  deliveryActive: (sessionId: string) => boolean
  /** The handle closed: `listed` keeps the chat's row in the agent-status store for its tab. */
  closeStatus: (sessionId: string, options: { listed: boolean }) => void
  /** Child work the provider reported running and not over, recorded or not. */
  childWorkOpen: (sessionId: string) => boolean
  reconcileLeases: (sessionId: string) => Promise<AgentSessionWireRefusal | null>
  forgetSubscribers: (sessionId: string) => void
  /** Drops the refs kept for a chat's turns, and the notes it was owed, once its record is gone,
   *  and until then only notes that a purge is under way. Never rejects. */
  deleteTurnSnapshots?: (sessionId: string) => Promise<void>
}) {
  let disposed = false
  const { sessions, serialize } = host
  const deps = () => host.context().deps
  const readRefusals = createJournalOpenReadRefusals(
    deferredStructuredAgentSessionLogger(() => deps().logger)
  )
  const stopAgent = (sessionId: string, ending: StructuredAgentSessionStopEnding) =>
    stopStructuredAgentSessionAgentUnderSerialize(host.context(), sessionId, ending)

  const holdQueuedOnClose = async (sessionId: string) => {
    const session = sessions.get(sessionId)
    if (session) {
      // Nothing that was queued by the child may send while it winds down.
      await holdClosedStructuredAgentSessionSends(deps(), sessionId, session.journal, {
        mark: 'always'
      })
    }
  }

  const closeConversation = async (sessionId: string, atRest = false): Promise<boolean> => {
    // The handle carries the proof that releases a lease its child's wind-down could not.
    if (await releaseLeaseOfEndedStructuredAgentSessionChild(host.context(), sessionId)) {
      return false
    }
    return closeStructuredAgentSessionConversationUnderSerialize(
      {
        sessions,
        closeStatus: (id) => {
          const tabs = deps().store.getVisibleSessionTabIndex()
          // A legacy store cannot say, so the row stays; restart is the boundary that forgets.
          host.closeStatus(id, { listed: !tabs.present || tabs.sessionIds.includes(id) })
        }
      },
      sessionId,
      atRest
    )
  }

  const hasOpenDispatch = (sessionId: string): boolean => {
    const record = deps().store.getRecord(sessionId)
    return record !== null && deps().hasOpenDispatch?.(record) === true
  }
  const providerHoldsDispatch = (sessionId: string): boolean =>
    deps().adapter.holdsDispatch?.(sessionId) === true

  const holdStopClose = async <T>(
    sessionId: string,
    stop: () => Promise<T>,
    onCloseError?: (error: unknown) => void
  ): Promise<T> => {
    await holdQueuedOnClose(sessionId)
    const result = await stop()
    try {
      await closeConversation(sessionId)
    } catch (error) {
      if (!onCloseError) {
        throw error
      }
      onCloseError(error)
    }
    return result
  }

  const closeForWorkspaceSleep = async (
    sessionId: string,
    workspaceId: string,
    executionHostId: ExecutionHostId
  ): Promise<WorkspaceSleepCloseResult | null> => {
    const matches = (): boolean => {
      const location = deps().store.getRecord(sessionId)?.location
      return location?.workspaceId === workspaceId && location.executionHostId === executionHostId
    }
    const starts = workspaceSleepStartAborts(() => host.context().runtimeState, sessionId)
    // Pending creates do not yet have a record; their queued close waits for founding to finish.
    if (matches()) {
      starts.abort()
    }
    const closed = serialize(sessionId, async () => {
      if (!matches()) {
        return null
      }
      readRefusals.forget(sessionId)
      starts.abort()
      const record = deps().store.getRecord(sessionId)
      if (!record) {
        return null
      }
      const fence = record.lease.runtimeFence
      const admittedSends = deps().store.admittedSendCount(sessionId)
      const session = sessions.get(sessionId)
      const child = session?.child
      const owned = deps().adapter.hasOwnedAcquisition?.(sessionId) === true
      const stopped = await holdStopClose(
        sessionId,
        () =>
          stopWorkspaceSleepChat({
            deps: deps(),
            sessions,
            stopAgent,
            sessionId,
            fence,
            child,
            owned,
            now: () => host.context().now()
          }),
        (error) =>
          deps().logger.warn('closing a stopped workspace chat handle failed', {
            scope: 'workspace-chat-close',
            sessionId,
            error
          })
      )
      // Lease release advances the fence; preserve the value after this close for the caller's
      // final identity check against a later restart.
      return {
        fence: deps().store.getRecord(sessionId)?.lease.runtimeFence ?? fence,
        stopped,
        admittedSends
      }
    })
    return starts.settle({ deps: deps(), sessions, sessionId }, await closed)
  }

  const idleSweep = new StructuredAgentSessionIdleSweep({
    sessions,
    serialize,
    now: () => host.context().now(),
    isDisposed: () => disposed,
    deliveryActive: host.deliveryActive,
    childWorkOpen: host.childWorkOpen,
    store: {
      getRecord: (sessionId) => deps().store.getRecord(sessionId),
      replacedRuntime: (sessionId) => deps().store.replacedRuntime(sessionId)
    },
    hasOpenDispatch,
    providerHoldsDispatch,
    parkedChild: (sessionId) => deps().adapter.parkedChild?.(sessionId) ?? null,
    // The host puts an idle agent to rest: a turn it cuts short is news, not the user's Stop.
    stopAgent: (sessionId) => stopAgent(sessionId, { cause: 'evict', resting: true }),
    // A host stop: the child's end rejects what it was handed and writes the one error row, and
    // the delivery loop rejects what is still queued under the same row, all worded from the
    // hostStopped fact.
    stopStartingAgent: (sessionId) =>
      stopStructuredAgentSessionAgentUnderSerialize(host.context(), sessionId, {
        cause: 'host-stop'
      }),
    closeConversation: (sessionId) => closeConversation(sessionId, true),
    logger: deps().logger,
    ...deps().idleSweep
  })

  const stopStartingChild = (
    sessionId: string,
    expired: StructuredAgentSessionProviderChildIdentity | null
  ): void => {
    void serialize(sessionId, async () => {
      const session = sessions.get(sessionId)
      const child = session?.child
      if (
        !expired ||
        !session ||
        !child ||
        child.phase !== 'starting' ||
        !sameProviderChild(child, expired)
      ) {
        return
      }
      const record = deps().store.getRecord(sessionId)
      if (
        record &&
        restorableAgentSessionRelay(record) &&
        (await deps().adapter.detachForRestart?.(sessionId, child.fence)) === true
      ) {
        await parkRelayAdoptionUnderSerialize(host.context(), sessionId, session, child)
        return
      }
      await stopStructuredAgentSessionAgentUnderSerialize(host.context(), sessionId, {
        cause: 'host-stop'
      })
    }).catch((error: unknown) =>
      deps().logger.warn('stopping an agent that could not finish starting failed', {
        scope: 'startup-limit',
        sessionId,
        error
      })
    )
  }
  return {
    closeForWorkspaceSleep,
    idleSweep,
    stopAgent,
    closeConversation,
    /** A host stop of the child the expired attempt published, if it is still that one and still
     *  starting: its end fails what is queued, as the idle sweep's stop of a start does. */
    expireStartup: ({ sessionId, child }: StructuredAgentSessionExpiredStartup): void =>
      stopStartingChild(sessionId, child),
    /** A start that cannot finish ends as one past its limit does, outside the caller's step. */
    stopStartingChild,
    failStartingChild: (
      sessionId: string,
      failed: StructuredAgentSessionProviderChildIdentity,
      error: unknown,
      openMs: number
    ): Promise<void> =>
      serialize(sessionId, async () => {
        const session = sessions.get(sessionId)
        const child = session?.child
        if (!session || !child || child.close || !sameProviderChild(child, failed)) {
          return
        }
        if (
          error instanceof AgentSessionRelayAdoptionError &&
          (await parkRelayAdoptionUnderSerialize(host.context(), sessionId, session, child))
        ) {
          return
        }
        const failure = providerStartupFailureFact(error)
        // The journal keeps only the fact; the original error is otherwise lost.
        deps().logger.warn('a provider could not finish starting', {
          scope: 'provider-open-failed',
          sessionId,
          failure: failure.kind,
          ...failure.requestTimeout,
          openMs,
          error
        })
        try {
          await recordStructuredAgentSessionStartFailure(
            { journal: session.journal, fence: child.fence },
            {
              startKey: child.generation,
              ...structuredAgentSessionStartFailure(
                { failure },
                structuredAgentSessionFailureWordsContext(deps().store.getRecord(sessionId))
              )
            }
          ).catch((writeError: unknown) =>
            deps().logger.warn('recording a failed provider open failed', {
              scope: 'provider-open-failure',
              sessionId,
              error: writeError
            })
          )
          await stopAgent(sessionId, {
            cause: 'host-stop',
            reason: error instanceof Error ? error.message : String(error),
            failure
          })
        } finally {
          host.context().runtimeState.startupAttempts.childEnded(sessionId, child)
        }
      }),
    /** Quit has begun: nothing opens a conversation or sweeps one after this. */
    dispose: (): void => {
      disposed = true
      idleSweep.dispose()
      host.context().runtimeState.startupAttempts.dispose()
    },
    /**
     * The only way any code reaches a session. An open conversation answers without the lock, so
     * a read never waits behind a start; a closed one is opened once, under it. Nothing here
     * touches the lease or starts a child. Use the result before the next `await`: a close can
     * drop it after.
     */
    conversation: async (sessionId: string): Promise<StructuredAgentSessionHostSession> => {
      const open = sessions.get(sessionId)
      if (open) {
        readRefusals.forget(sessionId)
        return open
      }
      const record = deps().store.getRecord(sessionId)
      if (!record) {
        throw agentSessionRefusalError('agent_session_identity_required', {
          reason: 'recordMissing'
        })
      }
      return serialize(sessionId, async () => {
        // Read at the open itself: a read queued before quit began runs after it.
        if (disposed) {
          throw new AgentSessionRefusalError(AGENT_SESSION_NOT_ATTACHED)
        }
        const session = await host.open(sessionId).catch((error: unknown) => {
          throw readRefusals.refusal(sessionId, error)
        })
        if (!session) {
          throw agentSessionRefusalError('agent_session_identity_required', {
            reason: 'recordMissing'
          })
        }
        readRefusals.forget(sessionId)
        return session
      })
    },
    /** Ends a chat's resources, not the chat: its record and journal stay on disk, and what is
     *  still queued waits for the chat's next turn; a person's unsent message stays as a card.
     *  `admit` decides in the session lane, after any send admitted first; false throws. */
    close: (
      sessionId: string,
      cause: StructuredAgentSessionCloseCause,
      admit?: () => boolean
    ): Promise<void> => {
      if (!admit) {
        // Outside the queue: a start the provider never answers must not hold the close behind it.
        host.context().runtimeState.acquireAborts.abort(sessionId, 'closed while starting')
      }
      return serialize(sessionId, async () => {
        if (admit && !admit()) {
          throw new Error('The user kept this chat open.')
        }
        readRefusals.forget(sessionId)
        host.context().runtimeState.acquireAborts.abort(sessionId, 'closed while starting')
        const record = deps().store.getRecord(sessionId)
        if (record && isLimitedAgentSession(record) && !sessions.get(sessionId)?.child) {
          // An agent left over from a crash still spends: find the recorded process and stop it.
          await host.reconcileLeases(sessionId)
          await host.context().runtimeState.resolveRecovery(sessionId)
        }
        await holdStopClose(sessionId, () => stopAgent(sessionId, { cause }))
      })
    },
    purgeConversation: (sessionId: string, clean: () => Promise<void>): Promise<void> => {
      const { runtimeState } = host.context()
      runtimeState.acquireAborts.abort(sessionId, 'purged while starting')
      return serialize(sessionId, async () => {
        runtimeState.acquireAborts.abort(sessionId, 'purged while starting')
        readRefusals.forget(sessionId)
        await holdQueuedOnClose(sessionId)
        await stopAgent(sessionId, { cause: 'evict' })
        await releaseLeaseOfEndedStructuredAgentSessionChild(host.context(), sessionId)
        const reconcileRefusal = await host.reconcileLeases(sessionId)
        const recovery = await runtimeState.resolveRecovery(sessionId)
        const { store, adapter } = deps()
        const record = store.getRecord(sessionId)
        if (
          reconcileRefusal !== null ||
          recovery === 'unresolved' ||
          store.readOnly ||
          store.isSessionUnreadable(sessionId) ||
          adapter.hasOwnedAcquisition?.(sessionId) === true ||
          (record && !agentSessionLeaseIsReleased(record.lease))
        ) {
          throw new Error('Cannot prove the chat has stopped before purge.')
        }
        const session = sessions.get(sessionId)
        if (session) {
          sessions.delete(sessionId)
          await session.journal.close()
        }
        // Keep the record as the exact provider locator until external cleanup succeeds.
        await clean()
        // Also before the purge: a host that stops after it still knows to drop the snapshots.
        await host.deleteTurnSnapshots?.(sessionId)
        await store.purgeConversation(sessionId)
        await host.deleteTurnSnapshots?.(sessionId)
        host.closeStatus(sessionId, { listed: false })
        host.forgetSubscribers(sessionId)
      })
    }
  }
}
