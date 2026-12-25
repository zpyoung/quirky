// Makes a chat beside an existing one, in its workspace: at rest, so no agent starts before the
// record, the opening rows and any first message are committed.

import { randomUUID } from 'node:crypto'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session-account-home'
import type { StructuredAgentId } from '../../../../shared/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../../../shared/agent-session-record'
import type { StructuredAgentSessionFirstMessage } from '../../../../shared/structured-agent-session-create'
import { createStructuredAgentSessionOperationId } from '../../../../shared/structured-agent-session-mutation'
import type { JournalReplacementItem } from '../../../native-chat/agent-session-journal/journal-epoch-replacement'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import type { AgentSessionFoundingSeed } from '../../agent-session-reservation-admission'
import type { RpcContext } from '../core'
import {
  commitStructuredAgentSessionCreate,
  prepareStructuredAgentSessionCreateForWorktree,
  structuredAgentSessionCreateIntentFingerprint
} from './structured-agent-session-create'
import { heldForkSeed } from './structured-agent-session-fork-seed'
import { structuredCallerFor } from './structured-agent-session-gate'
import { resolveUncommittedStructuredCreate } from './structured-agent-session-precommit-refusal'

/** The harness stretch a fork continues: what the new chat is created with. */
type StructuredAgentSessionForkSegment = {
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
  activate?: false
  /** Committed with the chat, for its agent to be given. */
  firstMessage?: StructuredAgentSessionFirstMessage
  /** A seeded fork's segments and owed handoff, written with the record so no crash splits them. */
  seed?: AgentSessionFoundingSeed
}

/** Throws when it is refused. The chat may exist all the same, with only its tab unconfirmed. */
export async function createForkedChat(
  host: StructuredAgentSessionHost,
  ctx: RpcContext,
  input: StructuredAgentSessionForkCreateInput
): Promise<void> {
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
      ...(input.firstMessage ? { firstMessage: input.firstMessage } : {}),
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
      ...(input.firstMessage ? { firstMessage: input.firstMessage } : {}),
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
  const seed = heldForkSeed(record, prepared.attachParams.accountHome, input.seed)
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
      ...(seed ? { foundingSeed: seed } : {})
    },
    activate: input.activate !== false
  })
  if (!result.ok) {
    throw new Error(result.refusal.message)
  }
}
