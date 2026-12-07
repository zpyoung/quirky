// `agentSession.fork`: a new chat that continues this one, on the harness that made the turn it
// forks from. When that harness is the chat's live one and copies its conversation, the provider
// conversation is copied through the same machinery "Resume in New CLI" uses
// (`copyStructuredChatRecordConversation`), the new chat adopts that copy through the ordinary create
// path, and its journal opens with a `fork` row ahead of the adopted history. Otherwise the new
// chat starts on that harness with the journal's history up to the turn copied into its journal, and
// the first message carries a handoff of it. Additive: a host without it lacks the method, and a
// client hides Fork when the host does not advertise `agent-session.v1-chat-methods.v1`.

import { randomUUID } from 'node:crypto'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session-account-home'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../../shared/agent-session-journal-item-key'
import {
  agentJournalLinkageFields,
  isRootAgentJournalItem
} from '../../../../shared/agent-session-journal-producer'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../../../shared/agent-session-journal-types'
import type { AgentJournalForkItem } from '../../../../shared/agent-session-journal-v1-items'
import {
  agentSessionProviderHandleChainHead,
  type StructuredAgentId
} from '../../../../shared/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../../../shared/agent-session-record'
import type { AgentSessionFoundingSeed } from '../../agent-session-reservation-admission'
import type {
  AgentSessionDormantSegment,
  AgentSessionPendingHandoff
} from '../../../../shared/agent-session-segment'
import {
  switchItemIdentity,
  type AgentJournalSwitchItem
} from '../../../../shared/agent-session-switch-item'
import {
  AgentSessionForkParams,
  type AgentSessionForkResult
} from '../../../../shared/rpc-contract/structured-agent-session-params'
import { createStructuredAgentSessionId } from '../../../../shared/structured-agent-session-create'
import { createStructuredAgentSessionOperationId } from '../../../../shared/structured-agent-session-mutation'
import {
  copyStructuredChatRecordConversation,
  deleteStructuredChatRecordConversationCopy
} from '../../../ai-vault/structured-chat-conversation-copy'
import type { JournalReplacementItem } from '../../../native-chat/agent-session-journal/journal-epoch-replacement'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/structured-agent-session-adapter'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/structured-agent-session-logger'
import {
  forkedConsultItems,
  settledForFork
} from '../../../native-chat/consult/consult-session-lifecycle-hooks'
import { segmentOfItem } from '../../../native-chat/harness-switch/segment-attribution'
import { structuredAgentRuntimeMetadata } from '../../structured-agent-runtime-metadata'
import { defineMethod, type RpcContext } from '../core'
import { requireStructuredSessionHost, structuredCallerFor } from './structured-agent-session-gate'
import {
  commitStructuredAgentSessionCreate,
  prepareStructuredAgentSessionCreateForWorktree,
  structuredAgentSessionCreateIntentFingerprint
} from './structured-agent-session-create'
import { resolveUncommittedStructuredCreate } from './structured-agent-session-precommit-refusal'

export const FORK_ITEM_IDENTITY = { provider: 'quirky', clientMessageId: 'fork' } as const

/** The harness stretch a fork continues: what the new chat is created with. */
export type StructuredAgentSessionForkSegment = {
  agent: StructuredAgentId
  accountHome: AgentSessionAccountHome
  options?: Record<string, string>
  permissionMode?: string
}

export type StructuredAgentSessionForkCreateInput = {
  sessionId: string
  record: AgentSessionRecord
  providerSessionId?: string
  segment?: StructuredAgentSessionForkSegment
  openingItems: JournalReplacementItem[]
  /** A seeded fork's segments and owed handoff, written with the record so no crash splits them. */
  seed?: AgentSessionFoundingSeed
}

/** What a fork needs from the host and the create path, so the decision order is testable alone. */
export type StructuredAgentSessionForkPorts = {
  record: (sessionId: string) => AgentSessionRecord | null
  isWorking: (sessionId: string) => Promise<boolean>
  /** Whether this chat's live agent copies its conversation. */
  canCopy: (record: AgentSessionRecord) => boolean
  /** Copies the chat's provider conversation; answers the copy. */
  copy: (record: AgentSessionRecord) => Promise<StructuredAgentSessionForkCopy>
  /** Deletes a copy no chat adopted; answers whether it is gone. */
  discardCopy: (
    record: AgentSessionRecord,
    copy: StructuredAgentSessionForkCopy
  ) => Promise<boolean>
  /** The chat's journal as it stands, for attributing the fork point and seeding a copy from it. */
  history: (sessionId: string) => Promise<readonly AgentJournalRenderItem[]>
  /**
   * Creates the chat, its journal opening with `openingItems`. With `providerSessionId` it adopts
   * that copy. Without, it starts empty on `segment`, its record carrying `seed`.
   */
  create: (input: StructuredAgentSessionForkCreateInput) => Promise<void>
  /** Whether a record for the new chat exists now. */
  exists: (sessionId: string) => boolean
  rename: (sessionId: string, title: string) => Promise<void>
  /** The id for the new chat, which runs `agent`. */
  newSessionId: (record: AgentSessionRecord, agent: StructuredAgentId) => string
  warn: StructuredAgentSessionLogger['warn']
}

/** A provider copy a fork made: its conversation id, and the file it was saved to when known. */
export type StructuredAgentSessionForkCopy = { providerSessionId: string; filePath?: string }

export function forkOpeningItem(
  record: AgentSessionRecord,
  fromItemId: string | undefined
): JournalReplacementItem {
  const body: AgentJournalForkItem = {
    kind: 'fork',
    fromSessionId: record.sessionId,
    ...(fromItemId ? { fromItemId } : {}),
    ...(record.conversationName ? { fromTitle: record.conversationName } : {})
  }
  return {
    identity: FORK_ITEM_IDENTITY,
    body,
    observedAt: Date.now(),
    turnScope: AGENT_JOURNAL_THREAD_SCOPE,
    ownerFence: 0
  }
}

/** The rows of the history a seeded fork carries: everything up to the end of the turn `fromItemId`
 *  opens, in journal order. The source's own `fork` rows are left out, so the new chat's journal
 *  opens with the one that names its direct source. The switch rows stay, so each turn keeps the harness that made it, with
 *  `segmentOf` mapping their segment ids to the ones the new chat knows. */
function seededHistory(
  items: readonly AgentJournalRenderItem[],
  fromItemId: string | undefined,
  segmentOf: (segmentId: string) => string
): { rows: JournalReplacementItem[]; lastItemId: string | null } {
  const from = fromItemId ? items.findIndex((item) => item.itemId === fromItemId) : -1
  let end = from === -1 ? items.length : from + 1
  const opensTurn = (item: AgentJournalRenderItem): boolean =>
    isRootAgentJournalItem(item) &&
    ((item.body.kind === 'message' && item.body.role === 'user') || item.body.kind === 'switch')
  while (from !== -1 && end < items.length && !opensTurn(items[end]!)) {
    end += 1
  }
  const kept = items
    .slice(0, end)
    .filter((item) => isRootAgentJournalItem(item) && item.body.kind !== 'fork')
  const rows = kept.flatMap((item): JournalReplacementItem[] => {
    const identity = parseAgentJournalItemKey(item.itemId)
    return identity
      ? [
          {
            identity,
            body:
              item.body.kind === 'switch'
                ? {
                    ...item.body,
                    fromSegmentId: segmentOf(item.body.fromSegmentId),
                    toSegmentId: segmentOf(item.body.toSegmentId)
                  }
                : settledForFork(item.body),
            observedAt: item.observedAt,
            ...(item.turnScope ? { turnScope: item.turnScope } : {}),
            ownerFence: 0,
            ...agentJournalLinkageFields(item)
          }
        ]
      : []
  })
  return { rows, lastItemId: kept.findLast((item) => item.body.kind !== 'switch')?.itemId ?? null }
}

/** The segments a seeded history names besides the one the new chat runs on, kept as records of
 *  who made those turns and with the account to fork them from. They carry no provider session, so
 *  none of them can be resumed. */
function carriedSegments(
  record: AgentSessionRecord,
  rows: readonly JournalReplacementItem[],
  sourceSegmentId: string | null
): AgentSessionDormantSegment[] {
  const named = new Set(
    rows.flatMap(({ body }) =>
      body.kind === 'switch' ? [body.fromSegmentId, body.toSegmentId] : []
    )
  )
  const known: AgentSessionDormantSegment[] = [
    ...(record.dormantSegments ?? []),
    ...(record.liveSegmentId
      ? [
          {
            segmentId: record.liveSegmentId,
            provider: record.provider,
            providerHandleChain: [],
            accountHome: record.accountHome,
            ...(record.options ? { options: record.options } : {}),
            ...(record.permissionMode ? { permissionMode: record.permissionMode } : {}),
            endedAtFence: 0,
            endedAfterItemId: null
          }
        ]
      : [])
  ]
  return known
    .filter(({ segmentId }) => named.has(segmentId) && segmentId !== sourceSegmentId)
    .map(({ segmentId, provider, accountHome, options, permissionMode }) => ({
      segmentId,
      provider,
      providerHandleChain: [],
      accountHome,
      ...(options ? { options } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      endedAtFence: 0,
      endedAfterItemId: null
    }))
}

/** The new chat's journal for a fork the harness cannot copy natively: the `fork` row, the history
 *  up to the fork point with its switch rows, and the switch row the first send's handoff is
 *  recorded on. `segmentId` is the source segment that made the fork point. */
function seededFork(
  record: AgentSessionRecord,
  agent: StructuredAgentId,
  items: readonly AgentJournalRenderItem[],
  fromItemId: string | undefined,
  segmentId: string | null
): {
  openingItems: JournalReplacementItem[]
  pendingHandoff?: AgentSessionPendingHandoff
  liveSegmentId: string
  dormantSegments: AgentSessionDormantSegment[]
} {
  const sourceSegmentId = segmentId ?? record.liveSegmentId ?? null
  const liveSegmentId = `seg_${randomUUID()}`
  const history = seededHistory(items, fromItemId, (id) =>
    id === sourceSegmentId ? liveSegmentId : id
  )
  const taken = new Set(history.rows.map((row) => agentJournalItemKey(row.identity)))
  let ordinal = 1
  while (taken.has(agentJournalItemKey(switchItemIdentity(ordinal)))) {
    ordinal += 1
  }
  const identity = switchItemIdentity(ordinal)
  const body: AgentJournalSwitchItem = {
    kind: 'switch',
    fromAgent: agent,
    toAgent: agent,
    fromSegmentId: liveSegmentId,
    toSegmentId: liveSegmentId,
    resumed: false,
    permission: null,
    handoff: history.lastItemId
      ? { state: 'pending' }
      : { state: 'fresh-fallback', reason: 'not-resumable' },
    origin: 'fork'
  }
  return {
    openingItems: [
      forkOpeningItem(record, fromItemId),
      ...history.rows,
      {
        identity,
        body,
        observedAt: Date.now(),
        turnScope: AGENT_JOURNAL_THREAD_SCOPE,
        ownerFence: 0
      }
    ],
    ...(history.lastItemId
      ? {
          pendingHandoff: {
            switchItemId: agentJournalItemKey(identity),
            kind: 'full' as const,
            sinceItemId: null,
            untilItemId: history.lastItemId,
            carriedPrompts: [],
            planDraft: null
          }
        }
      : {}),
    liveSegmentId,
    dormantSegments: carriedSegments(record, history.rows, sourceSegmentId)
  }
}

/** The new chat continues on the harness that made `fromItemId`: a native copy when that harness is
 *  the chat's live one and copies its conversation (whole: `fromItemId` is recorded on the `fork`
 *  row, since no agent's copy can stop at an item), else a fresh chat seeded from the journal up to
 *  that turn. */
export async function forkStructuredAgentSession(
  ports: StructuredAgentSessionForkPorts,
  params: { sessionId: string; fromItemId?: string; title?: string }
): Promise<AgentSessionForkResult> {
  const record = ports.record(params.sessionId)
  if (!record) {
    return { ok: false, reason: 'failed' }
  }
  let newSessionId = ports.newSessionId(record, record.provider)
  let copied: StructuredAgentSessionForkCopy | null = null
  try {
    if (await ports.isWorking(params.sessionId)) {
      return { ok: false, reason: 'busy' }
    }
    const items = await ports.history(params.sessionId)
    const origin = params.fromItemId ? segmentOfItem(items, record, params.fromItemId) : null
    if (origin?.live !== false && ports.canCopy(record)) {
      copied = await ports.copy(record)
      await ports.create({
        sessionId: newSessionId,
        record,
        providerSessionId: copied.providerSessionId,
        // the native copy imports the provider's transcript, which holds no consult items
        openingItems: [
          forkOpeningItem(record, params.fromItemId),
          ...forkedConsultItems(items, params.fromItemId, newSessionId)
        ]
      })
    } else {
      const source = origin && !origin.live ? origin.dormant : record
      if (!source) {
        return { ok: false, reason: 'failed' }
      }
      newSessionId = ports.newSessionId(record, source.provider)
      const seeded = seededFork(
        record,
        source.provider,
        items,
        params.fromItemId,
        origin?.segmentId ?? null
      )
      const { openingItems, liveSegmentId, dormantSegments, pendingHandoff } = seeded
      const { accountHome } = source
      await ports.create({
        sessionId: newSessionId,
        record,
        segment: {
          agent: source.provider,
          accountHome,
          ...(source.options ? { options: source.options } : {}),
          ...(source.permissionMode ? { permissionMode: source.permissionMode } : {})
        },
        openingItems,
        seed: {
          accountHome,
          liveSegmentId,
          ...(dormantSegments.length ? { dormantSegments } : {}),
          ...(pendingHandoff ? { pendingHandoff } : {})
        }
      })
    }
  } catch (error) {
    ports.warn('forking a chat failed', {
      scope: 'agent-session-fork',
      sessionId: record.sessionId,
      forkSessionId: newSessionId,
      error
    })
    // A refusal after the durable create (its tab unconfirmed) leaves a usable chat: that is the answer.
    if (ports.exists(newSessionId)) {
      return { ok: true, sessionId: newSessionId }
    }
    if (copied) {
      await discardUnadoptedCopy(ports, record, copied)
    }
    return { ok: false, reason: 'failed' }
  }
  if (params.title) {
    await ports.rename(newSessionId, params.title).catch(() => undefined)
  }
  return { ok: true, sessionId: newSessionId }
}

/** Deletes a copy the failed fork made, so it does not linger in the agent's history. Never throws:
 *  the fork's own failure is the answer either way. */
async function discardUnadoptedCopy(
  ports: StructuredAgentSessionForkPorts,
  record: AgentSessionRecord,
  copy: StructuredAgentSessionForkCopy
): Promise<void> {
  const fields = {
    scope: 'agent-session-fork-copy-cleanup',
    sessionId: record.sessionId,
    copySessionId: copy.providerSessionId
  }
  try {
    if (!(await ports.discardCopy(record, copy))) {
      ports.warn("the agent cannot delete a failed fork's conversation copy; it is kept", fields)
    }
  } catch (error) {
    ports.warn("deleting a failed fork's conversation copy failed", { ...fields, error })
  }
}

/** Whether a fork of `record` copies its provider conversation: the chat has one, and its agent's
 *  adapter copies conversations in-chat. */
export function structuredChatCopiesConversation(
  adapter: Pick<StructuredAgentSessionAdapter, 'copiesConversation'>,
  record: AgentSessionRecord
): boolean {
  return (
    (adapter.copiesConversation?.(record.provider) ?? false) &&
    agentSessionProviderHandleChainHead(record.providerHandleChain) !== null
  )
}

function hostPorts(
  host: StructuredAgentSessionHost,
  ctx: RpcContext
): StructuredAgentSessionForkPorts {
  const { store } = host.deps
  return {
    record: (sessionId) => store.getRecord(sessionId),
    isWorking: (sessionId) => host.isWorking(sessionId),
    canCopy: (record) => structuredChatCopiesConversation(host.deps.adapter, record),
    copy: async (record) => {
      const history = structuredAgentRuntimeMetadata(record.provider)?.sessionHistory
      const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
      if (!history || !head) {
        throw new Error('The chat has no provider conversation to copy.')
      }
      const copied = await copyStructuredChatRecordConversation(record, history.rowSessionId(head))
      if (!copied.forkedSession) {
        throw new Error('The agent made no copy of the conversation.')
      }
      const { sessionId, filePath } = copied.forkedSession
      return { providerSessionId: sessionId, ...(filePath ? { filePath } : {}) }
    },
    discardCopy: (record, copy) =>
      deleteStructuredChatRecordConversationCopy(record, {
        sessionId: copy.providerSessionId,
        ...(copy.filePath ? { filePath: copy.filePath } : {})
      }),
    history: async (sessionId) => (await host.journalSnapshot(sessionId)).items,
    create: async (input) => {
      const { record } = input
      const agent = input.segment?.agent ?? record.provider
      const resumeFrom = input.providerSessionId
        ? { providerSessionId: input.providerSessionId }
        : undefined
      const source = input.segment ?? record
      const options = {
        ...source.options,
        ...(source.permissionMode ? { permissionMode: source.permissionMode } : {})
      }
      const worktree = `id:${record.location.workspaceId}`
      const baseEnvelope = {
        sessionId: input.sessionId,
        clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      }
      const envelope = {
        ...baseEnvelope,
        payloadFingerprint: structuredAgentSessionCreateIntentFingerprint({
          envelope: baseEnvelope,
          worktree,
          agent,
          ...(resumeFrom ? { resumeFrom } : {}),
          options
        })
      }
      const caller = structuredCallerFor(ctx)
      const prepared = await resolveUncommittedStructuredCreate(() =>
        prepareStructuredAgentSessionCreateForWorktree({
          runtime: ctx.runtime,
          ensureHost: async () => host,
          envelope,
          worktree,
          agent,
          caller,
          ...(resumeFrom ? { resumeFrom } : {}),
          options,
          atRest: true
        })
      )
      if ('refusal' in prepared) {
        throw new Error(prepared.refusal.message)
      }
      const result = await commitStructuredAgentSessionCreate({
        runtime: ctx.runtime,
        caller,
        prepared: {
          ...prepared,
          openingItems: input.openingItems,
          ...(input.seed ? { foundingSeed: input.seed } : {})
        },
        activate: true
      })
      if (!result.ok) {
        throw new Error(result.refusal.message)
      }
    },
    exists: (sessionId) => store.getRecord(sessionId) !== null,
    rename: async (sessionId, title) => {
      await store.setConversationName(sessionId, title)
    },
    newSessionId: (_record, agent) => createStructuredAgentSessionId(agent, randomUUID),
    warn: (message, fields) => host.deps.logger.warn(message, fields)
  }
}

export const STRUCTURED_AGENT_SESSION_FORK_METHODS = [
  defineMethod({
    name: 'agentSession.fork',
    permission: 'workspace',
    params: AgentSessionForkParams,
    handler: async (params, ctx): Promise<AgentSessionForkResult> => {
      const { sessionId } = params.envelope
      const host = requireStructuredSessionHost(ctx, sessionId)
      return forkStructuredAgentSession(hostPorts(host, ctx), {
        sessionId,
        ...(params.fromItemId ? { fromItemId: params.fromItemId } : {}),
        ...(params.title ? { title: params.title } : {})
      })
    }
  })
]
