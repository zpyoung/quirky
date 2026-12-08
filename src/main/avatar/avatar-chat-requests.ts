import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { localWatcherTarget } from '../../shared/avatar/avatar-verb-arg-schemas'
import { ApprovalScopeSchema } from '../../shared/fork-heimdall/ledger-types'
import { WatcherOwnerFenceSchema } from '../../shared/fork-heimdall/fleet-types'
import {
  ChatHistoryResultSchema,
  ChatRequestsPieceSchema
} from '../../shared/public-rpc/public-methods/chat'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../shared/structured-agent-session-mutation'
import { AvatarGateError } from './avatar-gate-contract'
import type { AvatarRpcPort } from './avatar-rpc-port'

const MAX_REQUEST_PAGES = 50
const MAX_REQUEST_ATTEMPTS = 4

const PromptOption = z.looseObject({ id: z.string(), label: z.string().optional() })

/** One approval or question a chat is waiting on, as `agentSession.currentRequests` lists it. */
export const PendingRequestSchema = z.looseObject({
  itemId: z.string(),
  revision: z.number(),
  body: z.looseObject({
    kind: z.string(),
    title: z.string().optional(),
    displayName: z.string().optional(),
    description: z.string().optional(),
    detail: z.string().nullish(),
    blockedPath: z.string().optional(),
    subject: z.looseObject({ kind: z.string() }).optional(),
    question: z.string().optional(),
    options: z.array(PromptOption).default([]),
    freeTextQuestionId: z.string().optional(),
    resolution: z.looseObject({ state: z.string() }).optional()
  })
})
export type PendingRequest = z.infer<typeof PendingRequestSchema>

/** Throws when the requests can't be read completely: a caller that needs them never guesses. */
export async function readPendingRequests(
  rpc: AvatarRpcPort,
  hostId: string,
  sessionId: string
): Promise<PendingRequest[]> {
  let version: string = randomUUID()
  let pages = 0
  for (let attempt = 0; attempt < MAX_REQUEST_ATTEMPTS; attempt += 1) {
    let json = ''
    let cursor: number | undefined
    for (;;) {
      pages += 1
      if (pages > MAX_REQUEST_PAGES) {
        throw new Error('pending requests span too many pages')
      }
      const piece = ChatRequestsPieceSchema.parse(
        await rpc.call(hostId, 'agentSession.currentRequests', {
          sessionId,
          version,
          ...(cursor === undefined ? {} : { cursor })
        })
      )
      if (piece.restart) {
        version = piece.marker.version
        break
      }
      json += piece.json
      if (piece.nextCursor === null) {
        return z.array(PendingRequestSchema).parse(JSON.parse(json))
      }
      if (cursor !== undefined && piece.nextCursor <= cursor) {
        throw new Error('pending requests cursor did not advance')
      }
      cursor = piece.nextCursor
    }
  }
  throw new Error('pending requests kept changing while they were read')
}

async function readFence(
  rpc: AvatarRpcPort,
  hostId: string,
  sessionId: string
): Promise<number | null> {
  const parsed = ChatHistoryResultSchema.safeParse(
    await rpc.call(hostId, 'agentSession.history', { sessionId, direction: 'tail', limit: 1 })
  )
  const fence = parsed.success ? (parsed.data.page.fence ?? parsed.data.fence) : undefined
  return fence !== undefined && fence > 0 ? fence : null
}

const MutationResult = z.looseObject({
  ok: z.boolean().optional(),
  value: z.unknown().optional(),
  refusal: z.looseObject({ code: z.string(), message: z.string().optional() }).optional()
})

/**
 * Sends one fenced `agentSession.*` mutation as the host expects it: the envelope's fingerprint
 * covers exactly `fields`, and a host refusal becomes `avatar_verb_refused`.
 */
export async function mutateChat(
  rpc: AvatarRpcPort,
  hostId: string,
  call: {
    method: string
    fingerprintMethod?: string
    sessionId: string
    fields: Record<string, unknown>
  }
): Promise<unknown> {
  const envelope = {
    sessionId: call.sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
    expectedRuntimeFence: await readFence(rpc, hostId, call.sessionId),
    payloadFingerprint: structuredAgentSessionPayloadFingerprint({
      method: call.fingerprintMethod ?? call.method,
      sessionId: call.sessionId,
      fields: call.fields
    })
  }
  const result: unknown = await rpc.call(hostId, call.method, { envelope, ...call.fields })
  const parsed = MutationResult.safeParse(result)
  if (parsed.success && parsed.data.ok === false) {
    throw new AvatarGateError(
      'avatar_verb_refused',
      `The chat refused it: ${parsed.data.refusal?.message ?? parsed.data.refusal?.code ?? 'no reason given'}.`,
      { sessionId: call.sessionId }
    )
  }
  return parsed.success && parsed.data.ok === true ? parsed.data.value : result
}

const APPROVE_OPTION_IDS = ['allow', 'accept']
const DENY_OPTION_IDS = ['deny', 'decline']

/** The option id a decision maps to on an approval, or null when it offers none. */
export function approvalOptionFor(
  request: PendingRequest,
  decision: 'approve' | 'deny'
): string | null {
  const wanted = decision === 'approve' ? APPROVE_OPTION_IDS : DENY_OPTION_IDS
  return request.body.options.find((option) => wanted.includes(option.id))?.id ?? null
}

/** Answers a chat's approval with the item's current revision. */
export function respondToChatApproval(
  rpc: AvatarRpcPort,
  hostId: string,
  sessionId: string,
  request: PendingRequest,
  decision: 'approve' | 'deny'
): Promise<unknown> {
  const optionId = approvalOptionFor(request, decision)
  if (optionId === null) {
    return Promise.reject(
      new AvatarGateError('avatar_verb_refused', `That request has no ${decision} option.`, {
        sessionId
      })
    )
  }
  return mutateChat(rpc, hostId, {
    method: 'agentSession.respondToApproval',
    fingerprintMethod: 'agentSession.respondTo:approval',
    sessionId,
    fields: { itemId: request.itemId, expectedRevision: request.revision, optionId }
  })
}

/** Answers a chat's question with one of its options, or free text where it takes any. */
export function respondToChatQuestion(
  rpc: AvatarRpcPort,
  hostId: string,
  sessionId: string,
  request: PendingRequest,
  answer: { optionId?: string; text?: string }
): Promise<unknown> {
  const target = { itemId: request.itemId, expectedRevision: request.revision }
  let fields: Record<string, unknown>
  if (answer.optionId !== undefined && request.body.options.some((o) => o.id === answer.optionId)) {
    fields = { ...target, optionId: answer.optionId }
  } else if (answer.text !== undefined && request.body.freeTextQuestionId !== undefined) {
    fields = {
      ...target,
      answers: [{ questionId: request.body.freeTextQuestionId, optionIds: [], other: answer.text }]
    }
  } else {
    return Promise.reject(
      new AvatarGateError('avatar_verb_refused', "That question doesn't take this answer.", {
        sessionId
      })
    )
  }
  return mutateChat(rpc, hostId, {
    method: 'agentSession.respondToQuestion',
    fingerprintMethod: 'agentSession.respondTo:question',
    sessionId,
    fields
  })
}

/** Stops a chat's current turn. */
export function cancelChatTurn(
  rpc: AvatarRpcPort,
  hostId: string,
  sessionId: string
): Promise<unknown> {
  return mutateChat(rpc, hostId, { method: 'agentSession.cancel', sessionId, fields: {} })
}

const HEIMDALL_DETAIL = z.looseObject({
  watcher: z.looseObject({ ownerFence: WatcherOwnerFenceSchema }),
  ledger: z.looseObject({
    entries: z
      .array(
        z.looseObject({
          kind: z.string(),
          status: z.string().optional(),
          approvalScope: ApprovalScopeSchema.optional()
        })
      )
      .optional()
  })
})

async function readHeimdallDetail(rpc: AvatarRpcPort, hostId: string, watcherId: string) {
  return HEIMDALL_DETAIL.parse(
    await rpc.call(hostId, 'heimdall:detail', localWatcherTarget(watcherId))
  )
}

/** The watcher's current owner fence, which every command on it must carry. */
export async function readHeimdallFence(
  rpc: AvatarRpcPort,
  hostId: string,
  watcherId: string
): Promise<z.infer<typeof WatcherOwnerFenceSchema>> {
  return (await readHeimdallDetail(rpc, hostId, watcherId)).watcher.ownerFence
}

/** The watcher's owner fence and the scope of its open plan approval, or null when it has none. */
export async function readHeimdallApproval(
  rpc: AvatarRpcPort,
  hostId: string,
  watcherId: string
): Promise<{
  ownerFence: z.infer<typeof WatcherOwnerFenceSchema>
  scope: z.infer<typeof ApprovalScopeSchema>
} | null> {
  const detail = await readHeimdallDetail(rpc, hostId, watcherId)
  const open = (detail.ledger.entries ?? []).filter(
    (entry) => entry.kind === 'escalation' && entry.status === 'open' && entry.approvalScope
  )
  const scope = open.at(-1)?.approvalScope
  return scope === undefined ? null : { ownerFence: detail.watcher.ownerFence, scope }
}
