import { randomUUID } from 'node:crypto'
import { readInjectedAgentSessionId } from '../../shared/agent-session-caller-env'
import { AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY } from '../../shared/consult/consult-capability'
import { resolvePeerRef } from '../../shared/consult/consult-saved-peer'
import { ASK_MAX_CHUNK_MS } from '../../shared/fork-ask-question-tool/ask-question-schema'
import { isTuiAgent } from '../../shared/tui-agent-config'
import type {
  AgentSessionConsultOpenPointResult,
  AgentSessionConsultRosterResult,
  AgentSessionConsultStartResult
} from '../../shared/rpc-contract/consult-params'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../shared/structured-agent-session-mutation'
import { REPEATED_FLAG_SEPARATOR } from '../args'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../flags'
import { getOptionalPositiveSafeIntegerFlag } from '../fork-ask-question-tool/ask-cli-flags'
import { callWithTransportRetry } from '../fork-ask-question-tool/ask-cli-transport-retry'
import { RuntimeClientError } from '../runtime-client'
import { stopPeersOnInterrupt } from './consult-cli-interrupt'
import { waitConsultChunkWithRetry } from './consult-cli-wait'

const NOT_IN_CHAT = 'quirky consult runs inside a Quirky chat'
const HOST_TOO_OLD = "This Quirky host doesn't support quirky consult yet."

// What each host refusal means to the lead's shell, in the stable exit-code vocabulary.
const REFUSAL_CODE: Readonly<Record<string, string>> = {
  'peer-unknown': 'not_found',
  'not-found': 'not_found',
  'peer-unavailable': 'unavailable',
  'peer-ineligible': 'unavailable',
  unavailable: 'unavailable',
  'caller-is-peer': 'unauthorized',
  'session-refused': 'unauthorized',
  conflict: 'conflict',
  method_not_found: 'incompatible_runtime'
}

/** A host refusal as the error the lead's shell exits with; anything else passes through. */
export function consultCliError(error: unknown): unknown {
  if (!(error instanceof RuntimeClientError)) {
    return error
  }
  const code = REFUSAL_CODE[error.code]
  if (code === undefined) {
    return error
  }
  return code === 'incompatible_runtime'
    ? new RuntimeClientError(code, HOST_TOO_OLD)
    : new RuntimeClientError(code, error.message, { reason: error.code })
}

async function consultCall<T>(
  ctx: HandlerContext,
  method: string,
  params: Record<string, unknown>,
  timeoutMs?: number
): Promise<T> {
  try {
    const response = await callWithTransportRetry(() =>
      ctx.client.call<T>(method, params, timeoutMs === undefined ? undefined : { timeoutMs })
    )
    return response.result
  } catch (error) {
    throw consultCliError(error)
  }
}

function requireChatSessionId(): string {
  const sessionId = readInjectedAgentSessionId()
  if (!sessionId) {
    throw new RuntimeClientError('invalid_environment', NOT_IN_CHAT)
  }
  return sessionId
}

async function requireHostSupport(ctx: HandlerContext): Promise<void> {
  const status = await ctx.client.call<{ capabilities?: string[] }>('status.get')
  if (!status.result.capabilities?.includes(AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError('incompatible_runtime', HOST_TOO_OLD)
  }
}

/** Made once per command, so a retried call carries the same operation id and is not repeated. */
function mutationEnvelope(sessionId: string, method: string, fields: Record<string, unknown>) {
  return {
    sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
    // the host admits consult writes by caller session, not by fence
    expectedRuntimeFence: 1,
    payloadFingerprint: structuredAgentSessionPayloadFingerprint({ method, sessionId, fields })
  }
}

function positionalWords(ctx: HandlerContext, flag: string): string[] {
  const value = getOptionalStringFlag(ctx.flags, flag)
  return value === undefined ? [] : value.split(REPEATED_FLAG_SEPARATOR)
}

export type ConsultTarget = { peers: { name: string; key: string }[]; brief: string }

type RosterPeer = AgentSessionConsultRosterResult['peers'][number]

/**
 * A saved peer's name, or `harness/model` for a harness the roster offers ad hoc. A known harness
 * the roster doesn't offer, or offers as unavailable here, is refused rather than read as the brief.
 */
function peerKeyFor(word: string, roster: readonly RosterPeer[]): string | undefined {
  const saved = roster.find((peer) => peer.saved && peer.name === word)
  if (saved) {
    return saved.key
  }
  const adHoc = resolvePeerRef({ kind: 'name', name: word }, [])
  if (!adHoc || !isTuiAgent(adHoc.agent)) {
    return undefined
  }
  // the roster's ad hoc rows are one per eligible harness, with an empty model
  const harness = roster.find(
    (peer) => !peer.saved && peer.model === '' && peer.agent === adHoc.agent
  )
  if (!harness) {
    throw new RuntimeClientError(
      'unavailable',
      `${adHoc.agent} can't be a peer: Quirky can't keep it read-only. Nothing was sent.`
    )
  }
  if (harness.unavailableReason !== null) {
    throw new RuntimeClientError(
      'unavailable',
      `${adHoc.agent} isn't available as a peer on this host: ${harness.unavailableReason}. Nothing was sent.`
    )
  }
  return adHoc.key
}

/**
 * Splits `<peer>... <brief>`: every leading word that names a saved peer or a `harness/model` is a
 * peer, and the first word that names neither starts the brief. A leading `harness/model` of a
 * known harness that can't be a peer here throws `unavailable`.
 */
export function splitConsultWords(
  words: readonly string[],
  roster: readonly RosterPeer[]
): ConsultTarget {
  const peers: ConsultTarget['peers'] = []
  let index = 0
  for (; index < words.length; index += 1) {
    const name = words[index] ?? ''
    const key = peerKeyFor(name, roster)
    if (key === undefined) {
      break
    }
    peers.push({ name, key })
  }
  const brief = words.slice(index).join(' ').trim()
  if (peers.length === 0) {
    throw new RuntimeClientError(
      'not_found',
      words.length === 0
        ? 'Name at least one peer, then the brief.'
        : `No saved peer or harness/model is named "${words[0]}".`
    )
  }
  if (brief.length === 0) {
    throw new RuntimeClientError('invalid_argument', 'Give the brief after the peer names.')
  }
  return { peers, brief }
}

async function waitAndPrint(
  ctx: HandlerContext,
  consultId: string,
  chunkMs: number | undefined,
  hasContactedRuntime: boolean
): Promise<void> {
  try {
    const envelope = await waitConsultChunkWithRetry(
      ctx.client,
      consultId,
      chunkMs,
      hasContactedRuntime
    )
    // exit 0 for every envelope: a decline is an outcome for the lead to reason about
    console.log(JSON.stringify(envelope))
  } catch (error) {
    throw consultCliError(error)
  }
}

export const CONSULT_HANDLERS: Record<string, CommandHandler> = {
  consult: async (ctx) => {
    const leadSessionId = requireChatSessionId()
    const chunkMs = getOptionalPositiveSafeIntegerFlag(ctx.flags, 'chunk-ms', ASK_MAX_CHUNK_MS)
    const effort = getOptionalStringFlag(ctx.flags, 'effort')
    const fresh = ctx.flags.get('fresh') === true
    await requireHostSupport(ctx)
    const { peers: roster } = await consultCall<AgentSessionConsultRosterResult>(
      ctx,
      'agentSession.consult.roster',
      { leadSessionId }
    )
    const target = splitConsultWords(positionalWords(ctx, 'words'), roster)
    const method = 'agentSession.consult.start'
    const fields = {
      leadSessionId,
      peers: target.peers.map((peer) => ({ kind: 'name', name: peer.name })),
      brief: target.brief,
      ...(fresh ? { fresh } : {}),
      ...(effort === undefined ? {} : { effort })
    }
    const { consultId } = await consultCall<AgentSessionConsultStartResult>(ctx, method, {
      envelope: mutationEnvelope(leadSessionId, method, fields),
      ...fields
    })
    console.log(JSON.stringify({ status: 'started', consultId }))
    const stopOnInterrupt = stopPeersOnInterrupt(
      (peerKey, timeoutMs) => {
        const stopFields = { leadSessionId, consultId, peerKey }
        return ctx.client.call(
          'agentSession.consult.stopPeer',
          {
            envelope: mutationEnvelope(leadSessionId, 'agentSession.consult.stopPeer', stopFields),
            ...stopFields
          },
          { timeoutMs }
        )
      },
      target.peers.map((peer) => peer.key)
    )
    try {
      await waitAndPrint(ctx, consultId, chunkMs, true)
    } finally {
      stopOnInterrupt()
    }
  },

  // an interrupted wait just exits: it can't name the peers, and the consult's cards still land
  'consult wait': async (ctx) => {
    requireChatSessionId()
    const consultId = getRequiredStringFlag(ctx.flags, 'id')
    const chunkMs = getOptionalPositiveSafeIntegerFlag(ctx.flags, 'chunk-ms', ASK_MAX_CHUNK_MS)
    await requireHostSupport(ctx)
    await waitAndPrint(ctx, consultId, chunkMs, true)
  },

  'consult open-point': async (ctx) => {
    const leadSessionId = requireChatSessionId()
    const peer = getRequiredStringFlag(ctx.flags, 'peer')
    const text = positionalWords(ctx, 'text').join(' ').trim()
    if (text.length === 0) {
      throw new RuntimeClientError('invalid_argument', 'Give the point after the peer name.')
    }
    await requireHostSupport(ctx)
    const method = 'agentSession.consult.openPoint'
    const fields = { leadSessionId, peer, text }
    const result = await consultCall<AgentSessionConsultOpenPointResult>(ctx, method, {
      envelope: mutationEnvelope(leadSessionId, method, fields),
      ...fields
    })
    console.log(JSON.stringify({ openPointId: result.openPointId }))
  }
}
