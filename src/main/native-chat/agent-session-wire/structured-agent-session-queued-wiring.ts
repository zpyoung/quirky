// Host wiring for mid-turn queueing: builds the serialized drain from the
// host's mutation context and exposes the draft actions (Send, Delete, Resume, Edit), so the host
// class stays a description of its surface.

import type { StructuredAgentSessionMutationContext } from './structured-agent-session-host-mutations'
import type {
  StructuredAgentSessionCaller,
  StructuredAgentSessionHostSession
} from './structured-agent-session-host-types'
import { structuredAgentSessionConversationFence } from './structured-agent-session-provider-child'
import { hostStructuredAgentSessionCurrentWork } from './structured-agent-session-host-current-work'
import { StructuredAgentSessionQueuedMessageDrain } from './structured-agent-session-queued-messages'
import {
  switchHarnessForQueuedMessage,
  type HarnessSwitchHost
} from '../harness-switch/harness-switch-operation'
import {
  deleteQueuedStructuredAgentMessage,
  resumeStructuredAgentQueue,
  sendQueuedStructuredAgentMessage
} from './structured-agent-session-queued-mutations'
import { moveQueuedStructuredAgentMessage } from './structured-agent-session-queued-move'
import { sendAllQueuedStructuredAgentMessages } from './structured-agent-session-queue-batch'
import { deferredStructuredAgentSessionLogger } from './structured-agent-session-logger'
import {
  holdQueuedStructuredAgentMessageEdit,
  republish,
  updateQueuedStructuredAgentMessage
} from './structured-agent-session-queued-edit'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'

type JournalObserver = (sessionId: string, journal: AgentSessionJournal) => void

/** `sessions` are the live conversations (their `touch` is the idle sweep's activity renewal,
 *  which the drain's schedule rides); everything else comes from the host's mutation context,
 *  read lazily because the host's fields are still initializing when this is built. */
export function wireStructuredAgentSessionQueuedMessages(
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession> & {
    touch: (sessionId: string) => void
  },
  context: () => StructuredAgentSessionMutationContext,
  harnessHost: () => HarnessSwitchHost
) {
  const drain = new StructuredAgentSessionQueuedMessageDrain({
    sessions,
    switchTarget: async (sessionId, journal, agent, stillNext) => {
      const host = harnessHost()
      const ports = host.deps.queuedHarnessSwitch
      return ports
        ? switchHarnessForQueuedMessage(host, ports, sessionId, journal, agent, stillNext)
        : { status: 'refused', reason: 'This host cannot switch queued agents.' }
    },
    getRecord: (sessionId) => context().deps.store.getRecord(sessionId),
    serialize: (sessionId, task) => context().serialize(sessionId, task),
    conversationFence: (sessionId) =>
      structuredAgentSessionConversationFence(context().deps.store, sessionId),
    currentWork: (sessionId) =>
      hostStructuredAgentSessionCurrentWork({ store: context().deps.store, sessions }, sessionId),
    wakeDelivery: (sessionId) => context().wakeDelivery(sessionId),
    submissionReceipt: (sessionId) => context().deps.store.submissionReceipt(sessionId),
    // Read lazily, like the rest of this wiring: the host's deps are not assigned yet.
    logger: deferredStructuredAgentSessionLogger(() => context().deps.logger)
  })
  const deliveryObservers = new Set<JournalObserver>()
  const openObservers = new Set<JournalObserver>()
  const notifyObservers = (observers: ReadonlySet<JournalObserver>, sessionId: string): void => {
    if (observers.size === 0) {
      return
    }
    const journal = sessions.get(sessionId)?.journal
    if (!journal) {
      return
    }
    for (const observer of observers) {
      try {
        observer(sessionId, journal)
      } catch (error) {
        context().deps.logger.warn('a journal observer failed', {
          scope: 'queued-delivery-observer',
          sessionId,
          error
        })
      }
    }
  }
  return {
    drain,
    onChildWorkChanged: (sessionId: string) => drain.schedule(sessionId),
    observeDelivery: (observer: JournalObserver): (() => void) => {
      deliveryObservers.add(observer)
      return () => {
        deliveryObservers.delete(observer)
      }
    },
    observeOpen: (observer: JournalObserver): (() => void) => {
      openObservers.add(observer)
      return () => {
        openObservers.delete(observer)
      }
    },
    /** A conversation (re)opened: its edit leases wake the queue when a deadline passes. */
    onOpened: (sessionId: string) => {
      const journal = sessions.get(sessionId)?.journal
      journal?.queuedMessages.editLeases.onDeadline(() => {
        void context()
          .serialize(sessionId, async () => {
            if (sessions.get(sessionId)?.journal === journal) {
              republish(context(), sessionId, journal)
            }
          })
          .catch((error: unknown) =>
            context().deps.logger.warn('expiring a queued edit hold failed', {
              scope: 'queued-edit-hold',
              sessionId,
              error
            })
          )
      })
      notifyObservers(openObservers, sessionId)
      drain.schedule(sessionId)
    },
    queuedMessageUpdate: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof updateQueuedStructuredAgentMessage>[2]
    ) => updateQueuedStructuredAgentMessage(context(), caller, params),
    queuedMessageEditHold: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof holdQueuedStructuredAgentMessageEdit>[2]
    ) => holdQueuedStructuredAgentMessageEdit(context(), caller, params),
    /** Every journal publish: turn, submission, prompt, command and Stop
     *  settlements are all commits, and each re-derives the drain's gates. */
    /** `activity`: false for a generation's end, which wakes the drain but is no activity. */
    onJournalActivity: (sessionId: string, activity = true) => {
      if (activity) {
        sessions.touch(sessionId)
      }
      drain.schedule(sessionId)
      notifyObservers(deliveryObservers, sessionId)
    },
    queuedMessageSend: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof sendQueuedStructuredAgentMessage>[2]
    ) => sendQueuedStructuredAgentMessage(context(), caller, params),
    queuedMessagesSendAll: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof sendAllQueuedStructuredAgentMessages>[2]
    ) => sendAllQueuedStructuredAgentMessages(context(), caller, params),
    queuedMessageDelete: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof deleteQueuedStructuredAgentMessage>[2]
    ) => deleteQueuedStructuredAgentMessage(context(), caller, params),
    queuedMessageMove: (params: Parameters<typeof moveQueuedStructuredAgentMessage>[1]) =>
      moveQueuedStructuredAgentMessage(context(), params),
    queuedMessagesResume: (
      caller: StructuredAgentSessionCaller,
      params: Parameters<typeof resumeStructuredAgentQueue>[2]
    ) => resumeStructuredAgentQueue(context(), caller, params)
  }
}
