// Binds the mention service to this process: the agent-session host for chats, the registered
// terminal source for PTY agents, and the orchestration database for reachability.

import { createHash } from 'node:crypto'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import { AGENT_MENTION_ERROR_CODES as CODES } from '../../../shared/agent-mention-types'
import {
  incomingMentionItemIdentity,
  outgoingMentionItemIdentity,
  type AgentJournalMentionItem
} from '../../../shared/agent-session-mention-item'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/structured-agent-session-host'
import {
  StructuredAgentSessionMentionWriteRefused,
  writeStructuredAgentSessionMention
} from '../../native-chat/agent-session-wire/structured-agent-session-mentions'
import type { OrchestrationDb } from '../orchestration/db'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import { sendAgentTurn } from '../orchestration/send-agent-turn'
import { localOrchestrationCliCommand } from '../orchestration/cli-command'
import { structuredSessionMailReach } from '../orchestration/structured-session-mail-address'
import { resolveLineageRunningSession } from '../orchestration/structured-session-lineage'
import { AgentMentionDirectory } from './agent-mention-directory'
import { AgentMentionError } from './agent-mention-error'
import {
  type AgentMentionHeldFate,
  AgentMentionService,
  type AgentMentionHostPort,
  type AgentMentionTurnDelivery
} from './agent-mention-service'
import { agentMentionTerminalSource } from './agent-mention-terminal-source'
import type { AgentMentionDeliveryReference } from './agent-mention-delivery-watch'
import {
  agentMentionDeliveryWatches,
  terminalMentionDeliveryOwner
} from './agent-mention-delivery-recovery'
import { rewriteAgentMentionRecipient } from './agent-mention-recipient'
import { terminalMentionHandleStore } from './terminal-mention-handle-store'
import { normalizeSavedPeers } from '../../../shared/consult/consult-saved-peer'

/** The host's `<13-digit ms>-<32 hex>` shape, stable per ping so a retried send replays. */
export function agentMentionOperationId(pingId: string): string {
  const stamped = /^ping_(\d{13})_/.exec(pingId)?.[1]
  const ms = stamped ?? String(Date.now()).padStart(13, '0')
  return `${ms}-${createHash('sha256').update(pingId).digest('hex').slice(0, 32)}`
}

function requireHost() {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new AgentMentionError(
      CODES.undelivered,
      'This Quirky is not running its agent-session host. Nothing was sent.'
    )
  }
  return host
}

function mentionIdentity(body: AgentJournalMentionItem) {
  return body.direction === 'incoming'
    ? incomingMentionItemIdentity(body.pingId)
    : outgoingMentionItemIdentity(body.pingId)
}

function observeStructuredDelivery(
  host: StructuredAgentSessionHost,
  sessionId: string,
  reference: AgentMentionDeliveryReference,
  initial: 'queued' | 'pending',
  report: ((fate: AgentMentionHeldFate) => void) | undefined
): void {
  if (report) {
    const watches = agentMentionDeliveryWatches(host)
    watches.watch(host.queued.observeDelivery, sessionId, reference, initial, report)
    void host
      .conversationJournal(sessionId)
      .then((journal) => watches.refresh(sessionId, journal))
      .catch((error: unknown) =>
        host.deps.logger.warn('Could not observe ping delivery', { scope: 'agent-mention', error })
      )
  }
}

function createAgentMentionHostPort(): AgentMentionHostPort {
  return {
    async sendTurn({
      sessionId,
      body,
      pingId,
      callerKey,
      onSettled
    }): Promise<AgentMentionTurnDelivery> {
      const host = requireHost()
      const outcome = await sendAgentTurn({
        kind: 'structured-session',
        host,
        sessionId,
        callerKey,
        turn: {
          body,
          // as a person's message is: a busy chat holds it as a queued card
          delivery: 'queue',
          operationId: agentMentionOperationId(pingId),
          expectedRuntimeFence: host.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? 0
        }
      })
      switch (outcome.kind) {
        case 'refused':
          throw new AgentMentionError(
            CODES.undelivered,
            `The ping was refused: ${outcome.refusal.message}`
          )
        case 'queued': {
          const { messageId, state } = outcome.queued
          const initial = state === 'dispatched' ? 'pending' : 'queued'
          observeStructuredDelivery(
            host,
            sessionId,
            { kind: 'card', id: messageId },
            initial,
            onSettled
          )
          return initial
        }
        case 'sent': {
          const state = outcome.submission?.dispatchState
          if (state === 'rejected') {
            throw new AgentMentionError(CODES.undelivered, 'The chat rejected the ping.')
          }
          if (state !== 'accepted') {
            observeStructuredDelivery(
              host,
              sessionId,
              { kind: 'submission', id: outcome.clientMessageId },
              'pending',
              onSettled
            )
          }
          return state === 'accepted' ? 'accepted' : 'pending'
        }
      }
    },

    async sendTerminal({ terminalHandle, text, pingId, onSettled }) {
      const source = agentMentionTerminalSource()
      if (!source) {
        throw new AgentMentionError(
          CODES.targetUnsupported,
          'This Quirky cannot deliver pings to terminal agents yet. Nothing was sent.'
        )
      }
      return source.deliver({
        terminalHandle,
        text,
        pingId,
        ...(onSettled
          ? { onSettled: (fate) => onSettled(fate === 'dropped' ? 'undelivered' : fate) }
          : {})
      })
    },

    async writeMention(sessionId, body) {
      try {
        const host = requireHost()
        await writeStructuredAgentSessionMention({
          store: host.deps.store,
          sessionId,
          journal: await host.conversationJournal(sessionId),
          identity: mentionIdentity(body),
          body:
            body.delivery === 'pending' && body.peer.terminalHandle
              ? { ...body, terminalDeliveryOwner: terminalMentionDeliveryOwner }
              : body
        })
      } catch (error) {
        if (error instanceof StructuredAgentSessionMentionWriteRefused) {
          throw new AgentMentionError(CODES.undelivered, error.message)
        }
        throw error
      }
    },

    async findOutgoingMention(rootSessionId, pingId) {
      const host = requireHost()
      const key = agentJournalItemKey(outgoingMentionItemIdentity(pingId))
      for (const sessionId of resolveLineageRunningSession(host.deps.store, rootSessionId)
        .lineage) {
        const body = await host.readItemBody(sessionId, key).catch(() => null)
        if (body?.kind === 'mention') {
          return body
        }
      }
      return null
    }
  }
}

let service: AgentMentionService | null = null
let orchestrationDb: () => OrchestrationDb | null = () => null

/** The process's mention service; `db` reads the orchestration database reachability is judged by. */
let hostSettings: (() => { consultPeers?: unknown }) | null = null

function savedPeerNames(): ReadonlySet<string> {
  try {
    return new Set(normalizeSavedPeers(hostSettings?.().consultPeers).map((peer) => peer.name))
  } catch {
    return new Set()
  }
}

export function agentMentionService(db: () => OrchestrationDb | null): AgentMentionService {
  orchestrationDb = db
  service ??= new AgentMentionService({
    directory: new AgentMentionDirectory({
      store: () => getStructuredAgentSessionHost()?.deps.store ?? null,
      reach: (store, record) => structuredSessionMailReach(store, record, orchestrationDb()),
      terminals: agentMentionTerminalSource,
      terminalHandleStore: () => {
        const database = orchestrationDb()
        return database ? terminalMentionHandleStore(database) : null
      },
      savedPeerNames
    }),
    host: createAgentMentionHostPort(),
    cliCommand: localOrchestrationCliCommand
  })
  return service
}

export function resolveAgentMentionMailRecipient(
  to: string | undefined,
  runtime: Pick<QuirkyRuntimeService, 'ensureStructuredAgentSessionHost'>,
  db: OrchestrationDb
): Promise<string | undefined> {
  return rewriteAgentMentionRecipient(to, async () => {
    // Handles live on session records, which the host opens lazily.
    await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
    return agentMentionService(() => db).directory
  })
}

/** The mention service bound to `runtime`'s orchestration database, null while it cannot open. */
export function agentMentionServiceFor(
  runtime: Pick<QuirkyRuntimeService, 'getOrchestrationDb' | 'requireStore'>
): AgentMentionService {
  hostSettings = () => runtime.requireStore().getSettings()
  return agentMentionService(() => {
    try {
      return runtime.getOrchestrationDb()
    } catch {
      return null
    }
  })
}

/** Wraps a chat create so the new chat has a handle before anyone lists it. */
export function allocatingAgentMentionHandle<
  P extends { envelope: { sessionId: string } },
  C extends { runtime: Pick<QuirkyRuntimeService, 'getOrchestrationDb' | 'requireStore'> },
  R
>(create: (params: P, ctx: C) => Promise<R>): (params: P, ctx: C) => Promise<R> {
  return async (params, ctx) => {
    const created = await create(params, ctx)
    void agentMentionServiceFor(ctx.runtime)
      .directory.describeSession(params.envelope.sessionId)
      .catch(() => undefined)
    return created
  }
}
