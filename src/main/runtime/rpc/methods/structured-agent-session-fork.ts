// The header's whole-chat fork still uses the provider copy. Completed-response forks only read a
// frozen journal prefix and continue on the response's harness via the existing seeded handoff.

import { randomUUID } from 'node:crypto'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session-account-home'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../../../shared/agent-session-journal-types'
import {
  agentSessionProviderHandleChainHead,
  type StructuredAgentId
} from '../../../../shared/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../../../shared/agent-session-record'
import { agentSessionSendSubmission } from '../../../../shared/agent-session-wire'
import { SendBody } from '../../../../shared/rpc-contract/structured-agent-session-message-params'
import type { AgentSessionFoundingSeed } from '../../agent-session-reservation-admission'
import {
  AgentSessionForkParams,
  type AgentSessionCompletedFork,
  type AgentSessionForkResult
} from '../../../../shared/rpc-contract/structured-agent-session-params'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../../shared/structured-agent-session-mutation'
import { createStructuredAgentSessionId } from '../../../../shared/structured-agent-session-create'
import {
  copyStructuredChatRecordConversation,
  deleteStructuredChatRecordConversationCopy
} from '../../../ai-vault/structured-chat-conversation-copy'
import type { JournalReplacementItem } from '../../../native-chat/agent-session-journal/journal-epoch-replacement'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/structured-agent-session-adapter'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/structured-agent-session-logger'
import { forkedConsultItems } from '../../../native-chat/consult/consult-session-lifecycle-hooks'
import {
  segmentOfItem,
  type ItemSegment
} from '../../../native-chat/harness-switch/segment-attribution'
import { structuredAgentRuntimeMetadata } from '../../structured-agent-runtime-metadata'
import { defineMethod, type RpcContext } from '../core'
import { requireStructuredSessionHost, structuredCallerFor } from './structured-agent-session-gate'
import {
  commitStructuredAgentSessionCreate,
  prepareStructuredAgentSessionCreateForWorktree,
  structuredAgentSessionCreateIntentFingerprint
} from './structured-agent-session-create'
import { resolveUncommittedStructuredCreate } from './structured-agent-session-precommit-refusal'
import { defaultForkTitle, forkOpeningItem, seededFork } from './structured-agent-session-fork-seed'
import { normalizeAgentSessionConversationName } from '../../../../shared/agent-session-conversation-name'
import { frozenForkSource } from './structured-agent-session-fork-source'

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
  adoptedHistorySuffix?: JournalReplacementItem
  activate?: false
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
  copy: (
    record: AgentSessionRecord,
    targetSessionId: string
  ) => Promise<StructuredAgentSessionForkCopy>
  /** Deletes a copy no chat adopted; answers whether it is gone. */
  discardCopy: (
    record: AgentSessionRecord,
    copy: StructuredAgentSessionForkCopy,
    targetSessionId: string
  ) => Promise<boolean>
  /** The chat's journal as it stands, for attributing the fork point and seeding a copy from it. */
  history: (sessionId: string) => Promise<readonly AgentJournalRenderItem[]>
  snapshot?: (sessionId: string) => Promise<Pick<AgentJournalSnapshot, 'items' | 'submissions'>>
  askSideQuestion?: (sessionId: string, question: string) => Promise<boolean | undefined>
  /**
   * Creates the chat, its journal opening with `openingItems`. With `providerSessionId` it adopts
   * that copy. Without, it starts empty on `segment`, its record carrying `seed`.
   */
  create: (input: StructuredAgentSessionForkCreateInput) => Promise<void>
  /** Whether a record for the new chat exists now. */
  exists: (sessionId: string) => boolean
  /** The id for the new chat, which runs `agent`. */
  newSessionId: (record: AgentSessionRecord, agent: StructuredAgentId) => string
  warn: StructuredAgentSessionLogger['warn']
}

/** A provider copy a fork made: its conversation id, and the file it was saved to when known. */
export type StructuredAgentSessionForkCopy = {
  providerSessionId: string
  filePath?: string
  codexForkPermissionMode?: 'ask' | 'auto'
}

/** Whole-chat and legacy clients keep their existing path; exact forks never copy a moving provider tip. */
export async function forkStructuredAgentSession(
  ports: StructuredAgentSessionForkPorts,
  params: {
    sessionId: string
    fromItemId?: string
    title?: string
    completed?: AgentSessionCompletedFork
    expectedRuntimeFence?: number | null
  }
): Promise<AgentSessionForkResult> {
  let record = ports.record(params.sessionId)
  if (!record) {
    return { ok: false, reason: 'failed' }
  }
  let newSessionId: string | undefined
  let forkAgent: StructuredAgentId | undefined
  const { completed } = params
  const sideQuestion = completed?.sideQuestion?.trim()
  let copied: StructuredAgentSessionForkCopy | null = null
  try {
    let items: readonly AgentJournalRenderItem[]
    let fromItemId = params.fromItemId
    let origin: ItemSegment | null = null
    if (completed) {
      if (!ports.snapshot || (sideQuestion && !ports.askSideQuestion)) {
        return { ok: false, reason: 'unsupported' }
      }
      if (
        params.expectedRuntimeFence !== undefined &&
        params.expectedRuntimeFence !== record.lease.runtimeFence
      ) {
        return { ok: false, reason: 'busy' }
      }
      const frozen = await frozenForkSource(
        { record: ports.record, isWorking: ports.isWorking, snapshot: ports.snapshot },
        record,
        completed.throughItemId
      )
      if ('reason' in frozen) {
        return { ok: false, reason: frozen.reason }
      }
      record = frozen.record
      items = frozen.items
      fromItemId = frozen.throughItemId
      origin = frozen.origin
    } else {
      if (await ports.isWorking(params.sessionId)) {
        return { ok: false, reason: 'busy' }
      }
      items = await ports.history(params.sessionId)
      origin = fromItemId ? segmentOfItem(items, record, fromItemId) : null
    }
    const title = normalizeAgentSessionConversationName(params.title) ?? defaultForkTitle(record)
    const name = title ? { conversationName: title } : {}
    // A provider started from a handoff does not own the journal prefix it inherited.
    const hasSeededHistory = items.some(
      ({ body }) => body.kind === 'switch' && body.origin === 'fork'
    )
    const isolated = record.provider === 'antigravity'
    if (
      !completed &&
      !hasSeededHistory &&
      origin?.live !== false &&
      (!isolated || !fromItemId) &&
      ports.canCopy(record)
    ) {
      newSessionId = ports.newSessionId(record, record.provider)
      const copy = await ports.copy(record, newSessionId)
      const { codexForkPermissionMode } = copy
      if (record.provider === 'codex' && !codexForkPermissionMode) {
        throw new Error('Codex did not confirm the saved fork permissions.')
      }
      copied = copy
      const nativeHistory = isolated
        ? seededFork(record, record.provider, items, undefined, null, newSessionId, true)
        : undefined
      await ports.create({
        sessionId: newSessionId,
        record: codexForkPermissionMode
          ? { ...record, permissionMode: codexForkPermissionMode }
          : record.permissionMode === 'full-access'
            ? { ...record, permissionMode: 'ask' }
            : record,
        providerSessionId: copied.providerSessionId,
        openingItems:
          nativeHistory?.openingItems ?? forkedConsultItems(items, params.fromItemId, newSessionId),
        ...(!nativeHistory
          ? { adoptedHistorySuffix: forkOpeningItem(record, params.fromItemId) }
          : {}),
        ...(nativeHistory
          ? {
              seed: {
                ...name,
                accountHome: record.accountHome,
                liveSegmentId: nativeHistory.liveSegmentId,
                dormantSegments: nativeHistory.dormantSegments
              }
            }
          : title
            ? { seed: name }
            : {})
      })
    } else {
      const source = origin && !origin.live ? origin.dormant : record
      if (!source) {
        return { ok: false, reason: 'failed' }
      }
      if (source.provider === 'codex' && record.peerOf) {
        return { ok: false, reason: 'unsupported' }
      }
      forkAgent = source.provider
      newSessionId = ports.newSessionId(record, forkAgent)
      const seeded = seededFork(
        record,
        source.provider,
        items,
        fromItemId,
        origin?.segmentId ?? null,
        completed ? newSessionId : undefined
      )
      const { openingItems, liveSegmentId, dormantSegments, pendingHandoff } = seeded
      const { accountHome } = source
      await ports.create({
        sessionId: newSessionId,
        record,
        ...(completed ? { activate: false } : {}),
        segment: {
          agent: source.provider,
          accountHome,
          ...(source.options ? { options: source.options } : {}),
          ...(source.provider === 'codex' || source.permissionMode === 'full-access'
            ? { permissionMode: 'ask' }
            : source.permissionMode
              ? { permissionMode: source.permissionMode }
              : {})
        },
        openingItems,
        seed: {
          ...name,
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
    if (!newSessionId || !ports.exists(newSessionId)) {
      if (copied && newSessionId) {
        await discardUnadoptedCopy(ports, record, copied, newSessionId)
      }
      return { ok: false, reason: 'failed' }
    }
  }
  if (newSessionId === undefined) {
    return { ok: false, reason: 'failed' }
  }
  let questionAccepted: boolean | undefined
  if (sideQuestion && ports.askSideQuestion) {
    try {
      questionAccepted = await ports.askSideQuestion(newSessionId, sideQuestion)
    } catch (error) {
      ports.warn('sending a side question could not be confirmed', {
        scope: 'agent-session-side-chat',
        sessionId: newSessionId,
        error
      })
    }
  }
  return {
    ok: true,
    sessionId: newSessionId,
    ...(forkAgent && completed ? { agent: forkAgent } : {}),
    ...(questionAccepted === undefined ? {} : { questionAccepted })
  }
}

/** Deletes a copy the failed fork made, so it does not linger in the agent's history. Never throws:
 *  the fork's own failure is the answer either way. */
async function discardUnadoptedCopy(
  ports: StructuredAgentSessionForkPorts,
  record: AgentSessionRecord,
  copy: StructuredAgentSessionForkCopy,
  targetSessionId: string
): Promise<void> {
  const fields = {
    scope: 'agent-session-fork-copy-cleanup',
    sessionId: record.sessionId,
    copySessionId: copy.providerSessionId
  }
  try {
    if (!(await ports.discardCopy(record, copy, targetSessionId))) {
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
    copy: async (record, targetSessionId) => {
      const history = structuredAgentRuntimeMetadata(record.provider)?.sessionHistory
      const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
      if (!history || !head) {
        throw new Error('The chat has no provider conversation to copy.')
      }
      const copied = await copyStructuredChatRecordConversation(
        record,
        history.rowSessionId(head),
        targetSessionId
      )
      if (!copied.forkedSession) {
        throw new Error('The agent made no copy of the conversation.')
      }
      const { sessionId, filePath, codexForkPermissionMode } = copied.forkedSession
      return { providerSessionId: sessionId, filePath, codexForkPermissionMode }
    },
    discardCopy: (record, copy, targetSessionId) =>
      deleteStructuredChatRecordConversationCopy(
        record,
        {
          sessionId: copy.providerSessionId,
          ...(copy.filePath ? { filePath: copy.filePath } : {})
        },
        targetSessionId
      ),
    history: async (sessionId) => (await host.journalSnapshot(sessionId)).items,
    snapshot: host.journalSnapshot,
    askSideQuestion: async (sessionId, question) => {
      const record = store.getRecord(sessionId)
      if (!record) {
        return false
      }
      const parsed = SendBody.safeParse({
        kind: 'message',
        role: 'user',
        blocks: [
          {
            type: 'text',
            text: question.startsWith('/') ? `Side question:\n${question}` : question
          }
        ]
      })
      if (!parsed.success) {
        return false
      }
      const fields = { body: parsed.data }
      const result = await host.send(structuredCallerFor(ctx), {
        envelope: {
          sessionId,
          clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
          expectedRuntimeFence: record.lease.runtimeFence,
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: 'agentSession.send',
            sessionId,
            fields
          })
        },
        ...fields,
        userSend: true
      })
      if (!result.ok) {
        return false
      }
      let submission = agentSessionSendSubmission(result.value)
      if (submission?.dispatchState === 'pending') {
        const settled = await host.waitForSendSettlement(sessionId, result.value.clientMessageId, {
          until: 'answered',
          budgetMs: 12_000,
          ...(ctx.signal ? { signal: ctx.signal } : {})
        })
        submission = agentSessionSendSubmission(settled?.value)
      }
      switch (submission?.dispatchState) {
        case 'accepted':
          return true
        case 'rejected':
          return false
        default:
          return undefined
      }
    },
    create: async (input) => {
      const { record } = input
      const agent = input.segment?.agent ?? record.provider
      const resumeFrom =
        input.providerSessionId && agent !== 'antigravity'
          ? { providerSessionId: input.providerSessionId }
          : undefined
      const source = input.segment ?? record
      const options = {
        ...source.options,
        ...(source.permissionMode ? { permissionMode: source.permissionMode } : {})
      }
      if (options.permissionMode === 'full-access') {
        options.permissionMode = 'ask'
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
      const isolatedAdoption =
        agent === 'antigravity' && input.providerSessionId
          ? {
              providerHandle: {
                transport: 'acp',
                agent: 'antigravity' as const,
                nativeId: input.providerSessionId
              }
            }
          : undefined
      const result = await commitStructuredAgentSessionCreate({
        runtime: ctx.runtime,
        caller,
        prepared: {
          ...prepared,
          ...(isolatedAdoption
            ? {
                attachParams: {
                  ...prepared.attachParams,
                  accountHome: record.accountHome,
                  adopt: isolatedAdoption
                }
              }
            : {}),
          openingItems: input.openingItems,
          ...(input.adoptedHistorySuffix
            ? { adoptedHistorySuffix: input.adoptedHistorySuffix }
            : {}),
          ...(input.seed ? { foundingSeed: input.seed } : {})
        },
        activate: input.activate !== false
      })
      if (!result.ok) {
        throw new Error(result.refusal.message)
      }
    },
    exists: (sessionId) => store.getRecord(sessionId) !== null,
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
        ...(params.completed
          ? {
              completed: params.completed,
              expectedRuntimeFence: params.envelope.expectedRuntimeFence
            }
          : {}),
        ...(params.title ? { title: params.title } : {})
      })
    }
  })
]
