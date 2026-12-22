/**
 * Keyed values an agent's extensions publish beside its transcript (status, widgets, tool details).
 * The journal holds each write as an `agent-data` body, which a build that predates it keeps and
 * draws nothing for; clients receive the current values beside the page.
 */

import { z } from 'zod'
import type { AgentJournalBoundedPayload } from './agent-session-journal-types'

/** Client-declared: the client reads `agentData` and `agentDataChange`. */
export const AGENT_SESSION_AGENT_DATA_CLIENT_CAPABILITY =
  'agent-session.structured.agent-data.v1' as const

export const AGENT_DATA_KEY_MAX_LENGTH = 128
export const AGENT_DATA_VALUE_MAX_BYTES = 16 * 1024
export const AGENT_DATA_SESSION_KEY_LIMIT = 256
export const AGENT_DATA_SESSION_MAX_BYTES = 1024 * 1024
export const AGENT_DATA_FORMATS = ['text', 'lines', 'json'] as const
export type AgentDataFormat = (typeof AGENT_DATA_FORMATS)[number]

export type AgentJournalAgentDataItem = {
  kind: 'agent-data'
  key: string
  format: AgentDataFormat
  payload: AgentJournalBoundedPayload
  removed?: true
}

export type AgentDataValue = {
  key: string
  format: AgentDataFormat
  payload: AgentJournalBoundedPayload
  itemId?: string
  updatedAt: number
}

export type AgentDataChange = { set: AgentDataValue[]; removed: string[] }

/** What a history page and subscription frames add: the first carries every value in `agentData`,
 *  later ones only `agentDataChange`. */
export type AgentSessionAgentDataFields = {
  agentData?: AgentDataValue[]
  agentDataChange?: AgentDataChange
}

export const AgentJournalBoundedPayloadSchema = z.object({
  head: z.string(),
  byteLength: z.number(),
  digest: z.string(),
  truncated: z.boolean()
})

const key = z.string().min(1).max(AGENT_DATA_KEY_MAX_LENGTH)

/** The persisted body. `format` and `removed` are no closed sets, per the journal schema's rule. */
export const AGENT_JOURNAL_AGENT_DATA_ITEM_ARM = z.object({
  kind: z.literal('agent-data'),
  key,
  format: z.string().min(1),
  payload: AgentJournalBoundedPayloadSchema,
  removed: z.boolean().optional()
})

export const agentDataValueSchema = z.object({
  key,
  format: z.enum(AGENT_DATA_FORMATS),
  payload: AgentJournalBoundedPayloadSchema,
  itemId: z.string().min(1).optional().catch(undefined),
  updatedAt: z.number().finite()
})

export const agentDataChangeSchema = z.object({
  set: z.array(agentDataValueSchema),
  removed: z.array(key)
})
