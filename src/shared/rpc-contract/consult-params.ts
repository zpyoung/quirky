// Params and results for `agentSession.consult.*`. Not `.strict()`: a newer client may add a key
// an older host must still accept (docs/reference/remote-wire-compatibility.md, Rule 1).
//
// Mutating methods carry `envelope`, whose idempotency key also dedupes a repeated `start`. Reads
// (`wait`, `roster`) carry none.

import { z } from 'zod'
import { ASK_MAX_CHUNK_MS } from '../fork-ask-question-tool/ask-question-schema'
import { isStructuredAgentId } from '../agent-session-provider-handle-encoding'
import { PEER_MODEL_MAX_LENGTH, type ResolvedPeer } from '../consult/consult-saved-peer'
import { DEBATE_ROUNDS_MAX, DEBATE_ROUNDS_MIN } from '../consult/consult-limits'
import { openEnum } from '../zod-salvage'
import { Identifier, SessionId } from './structured-agent-session-identifiers'
import {
  MAX_BLOCKS,
  MAX_PROMPT_BYTES,
  SendImageRefBlock
} from './structured-agent-session-message-params'
import { MutationEnvelope } from './structured-agent-session-params'

const MAX_TEXT_LENGTH = 20_000
const MAX_BRIEF_LENGTH = 200_000
const MAX_PEER_FIELD_LENGTH = 512
const MAX_PEERS_PER_CONSULT = 8

const Text = z.string().min(1).max(MAX_TEXT_LENGTH)
const PeerField = z.string().min(1).max(MAX_PEER_FIELD_LENGTH)
const ConsultId = Identifier('Invalid consult id')
const PeerKey = Identifier('Invalid peer key')
const DebateId = Identifier('Invalid debate id')
const OpenPointId = Identifier('Invalid open point id')
const StructuredAgent = z.string().refine(isStructuredAgentId, 'Not a structured agent id')

export const PeerRefOrNameParam = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('saved'), peerId: PeerField }),
  z.object({
    kind: z.literal('ad-hoc'),
    agent: StructuredAgent,
    model: z.string().min(1).max(PEER_MODEL_MAX_LENGTH),
    effort: PeerField.nullable()
  }),
  z.object({ kind: z.literal('name'), name: PeerField })
])

export const CONSULT_REFUSAL_REASONS = [
  'peer-unknown',
  'peer-unavailable',
  'peer-ineligible',
  'caller-is-peer',
  'not-found',
  'conflict',
  'unavailable'
] as const
export type ConsultRefusalReason = (typeof CONSULT_REFUSAL_REASONS)[number]

/** What a refused consult call carries. `reason` degrades to undefined for one a newer host adds. */
export const ConsultRefusal = z.object({
  reason: openEnum(CONSULT_REFUSAL_REASONS, undefined),
  detail: z.string().optional()
})
export type ConsultRefusal = z.infer<typeof ConsultRefusal>

// Lead side: session-caller-only. The CLI fills `envelope.sessionId` from QUIRKY_AGENT_SESSION_ID.

/** Never blocks: past the budget it mints `consultId`, posts the budget question, and returns. */
export const AgentSessionConsultStartParams = z.object({
  envelope: MutationEnvelope,
  leadSessionId: SessionId,
  peers: z.array(PeerRefOrNameParam).min(1).max(MAX_PEERS_PER_CONSULT),
  brief: z.string().min(1).max(MAX_BRIEF_LENGTH),
  fresh: z.boolean().optional(),
  effort: PeerField.optional()
})
export type AgentSessionConsultStartResult = { consultId: string }

export const AgentSessionConsultWaitParams = z.object({
  consultId: ConsultId,
  chunkMs: z.number().int().positive().max(ASK_MAX_CHUNK_MS).optional()
})
export type AgentSessionConsultWaitResult = ConsultEnvelope

export const AgentSessionConsultOpenPointParams = z.object({
  envelope: MutationEnvelope,
  leadSessionId: SessionId,
  peer: PeerField,
  text: Text
})
export type AgentSessionConsultOpenPointResult = { openPointId: string }

// Owner side: desktop and phone.

export const AgentSessionConsultOwnerSendParams = z.object({
  envelope: MutationEnvelope,
  leadSessionId: SessionId,
  text: z.string().min(1).max(MAX_PROMPT_BYTES),
  images: z.array(SendImageRefBlock).max(MAX_BLOCKS).optional()
})
export type AgentSessionConsultOwnerSendResult = { consultId: string }

export const AgentSessionConsultRetryParams = z.object({
  envelope: MutationEnvelope,
  leadSessionId: SessionId,
  consultId: ConsultId,
  peerKey: PeerKey
})
export type AgentSessionConsultRetryResult = { ok: true }

export const AgentSessionConsultStopPeerParams = z.object({
  envelope: MutationEnvelope,
  leadSessionId: SessionId,
  consultId: ConsultId,
  peerKey: PeerKey
})
export type AgentSessionConsultStopPeerResult = { ok: true }

export const AgentSessionConsultStartFreshParams = z.object({
  envelope: MutationEnvelope,
  leadSessionId: SessionId,
  peerKey: PeerKey
})
export type AgentSessionConsultStartFreshResult = { ok: true }

export const AgentSessionConsultMarkOpenParams = z.object({
  envelope: MutationEnvelope,
  leadSessionId: SessionId,
  peerCardItemId: Identifier('Invalid peer card item id'),
  text: Text.optional()
})
export type AgentSessionConsultMarkOpenResult = { openPointId: string }

export const OPEN_POINT_RESOLUTIONS = ['sided-lead', 'sided-peer', 'dismissed'] as const

export const AgentSessionConsultResolveParams = z.object({
  envelope: MutationEnvelope,
  leadSessionId: SessionId,
  openPointId: OpenPointId,
  resolution: z.enum(OPEN_POINT_RESOLUTIONS)
})
export type AgentSessionConsultResolveResult = { ok: true }

export const AgentSessionConsultContinueToLeadParams = z.object({
  envelope: MutationEnvelope,
  leadSessionId: SessionId,
  consultId: ConsultId
})
export type AgentSessionConsultContinueToLeadResult = { ok: true }

export const AgentSessionConsultDebateStartParams = z.object({
  envelope: MutationEnvelope,
  leadSessionId: SessionId,
  peer: PeerRefOrNameParam,
  rounds: z.number().int().min(DEBATE_ROUNDS_MIN).max(DEBATE_ROUNDS_MAX).optional(),
  topic: Text
})
export type AgentSessionConsultDebateStartResult = { debateId: string }

export const DEBATE_CONTROL_ACTIONS = ['wrap-up', 'stop', 'add-round'] as const

export const AgentSessionConsultDebateControlParams = z.object({
  envelope: MutationEnvelope,
  leadSessionId: SessionId,
  debateId: DebateId,
  action: z.enum(DEBATE_CONTROL_ACTIONS)
})
export type AgentSessionConsultDebateControlResult = { ok: true }

export const AgentSessionConsultDebateDestinationsParams = z.object({
  envelope: MutationEnvelope,
  leadSessionId: SessionId
})

const destination = z.object({
  pluginKey: z.string().min(1).max(256),
  projectKey: z.string().min(1).max(512),
  generation: z.string().min(1).max(256)
})
export type DebateDestination = z.infer<typeof destination> & {
  title: string
  translations?: Partial<Record<'en' | 'es' | 'fr' | 'ko' | 'ja' | 'zh', string>>
}
export type AgentSessionConsultDebateDestinationsResult = { destinations: DebateDestination[] }

export const AgentSessionConsultDebateExportParams =
  AgentSessionConsultDebateDestinationsParams.extend({
    debateId: DebateId,
    destination,
    title: z.string().trim().min(1).max(300),
    context: z.string().max(MAX_TEXT_LENGTH),
    summary: z.string().max(MAX_TEXT_LENGTH),
    openPoints: z.string().max(MAX_TEXT_LENGTH)
  })
export type AgentSessionConsultDebateExportResult = { reference: string }

export const AgentSessionConsultDebateSaveDecisionParams = z.object({
  envelope: MutationEnvelope,
  leadSessionId: SessionId,
  debateId: DebateId,
  title: z.string().min(1).max(MAX_PEER_FIELD_LENGTH),
  context: z.string().max(MAX_TEXT_LENGTH),
  decision: z.string().max(MAX_TEXT_LENGTH),
  consequences: z.string().max(MAX_TEXT_LENGTH)
})
export type AgentSessionConsultDebateSaveDecisionResult = { decisionId: string }

export const AgentSessionConsultRosterParams = z.object({ leadSessionId: SessionId })
export type ConsultRosterPeer = ResolvedPeer & { unavailableReason: string | null }
export type AgentSessionConsultRosterResult = { peers: ConsultRosterPeer[] }

export const CONSULT_REPLY_STATES = ['replied', 'failed', 'incomplete'] as const

/** What `quirky consult` prints for the lead. A reply state a newer host adds reads as
 *  `incomplete`. */
export const ConsultEnvelope = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('pending'),
    consultId: z.string(),
    instruction: z.string()
  }),
  z.object({
    status: z.literal('done'),
    consultId: z.string(),
    replies: z.array(
      z.object({
        peer: z.string(),
        state: openEnum(CONSULT_REPLY_STATES, 'incomplete'),
        reply: z.string().nullable(),
        failure: z.string().nullable()
      })
    )
  }),
  z.object({
    status: z.literal('declined'),
    consultId: z.string(),
    reason: openEnum(['budget-declined'] as const, 'budget-declined')
  })
])
export type ConsultEnvelope = z.infer<typeof ConsultEnvelope>

/** The `instruction` a pending envelope carries: the exact command that resumes the wait. */
export function consultWaitInstruction(consultId: string): string {
  return `quirky consult wait --id ${consultId}`
}
