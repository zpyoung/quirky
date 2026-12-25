// The `switch` journal item: where a chat changed harness. One item per switch, written with the
// switch and revised in place once the handoff it owes is sent. It is not a v1 chat item, so a
// client that reads v1 items but predates `switch` gets the status row `switchItemDowngradeText`
// words, not an unknown kind.

import { z } from 'zod'
import { AGENT_CHAT_PERMISSION_MODES } from './agent-chat-permission-mode'
import type { AgentChatPermissionMode } from './agent-chat-permission-mode'
import type {
  AgentJournalBoundedPayload,
  AgentJournalItemIdentity
} from './agent-session-journal-types'
import type { StructuredAgentId } from './agent-session-provider-handle'
import { AI_VAULT_AGENT_LABELS } from './ai-vault-types'

export type AgentJournalSwitchHandoff =
  | { state: 'pending' }
  | {
      state: 'sent'
      kind: 'full' | 'catch-up'
      text: AgentJournalBoundedPayload
      turnsIncluded: number
      turnsTotal: number
      tokens: number
      transcriptPath: string | null
      /** The message it went ahead of; absent on rows from older hosts. */
      carriedBy?: string
    }
  | { state: 'fresh-fallback'; reason: 'not-resumable' | 'account-gone' | 'catch-up-too-large' }

export type AgentJournalSwitchItem = {
  kind: 'switch'
  fromAgent: StructuredAgentId
  toAgent: StructuredAgentId
  fromSegmentId: string
  toSegmentId: string
  /** A switch-back resumed the agent's own session. */
  resumed: boolean
  /** Set only when the mode changed. */
  permission: { from: AgentChatPermissionMode; to: AgentChatPermissionMode } | null
  handoff: AgentJournalSwitchHandoff
  origin: 'switch' | 'rewind' | 'fork'
}

const BoundedPayload = z.object({
  head: z.string(),
  byteLength: z.number(),
  digest: z.string(),
  truncated: z.boolean()
})

const PermissionMode = z.enum([...AGENT_CHAT_PERMISSION_MODES])

const HandoffKind = z.enum(['full', 'catch-up'])

const SwitchHandoff = z.discriminatedUnion('state', [
  z.object({ state: z.literal('pending') }),
  z.object({
    state: z.literal('sent'),
    kind: HandoffKind,
    text: BoundedPayload,
    turnsIncluded: z.number().int().nonnegative(),
    turnsTotal: z.number().int().nonnegative(),
    tokens: z.number().int().nonnegative(),
    transcriptPath: z.string().nullable(),
    carriedBy: z.string().min(1).optional()
  }),
  z.object({
    state: z.literal('fresh-fallback'),
    reason: z.enum(['not-resumable', 'account-gone', 'catch-up-too-large'])
  })
])

export const AGENT_JOURNAL_SWITCH_ITEM_ARM = z.object({
  kind: z.literal('switch'),
  fromAgent: z.string().min(1),
  toAgent: z.string().min(1),
  fromSegmentId: z.string().min(1),
  toSegmentId: z.string().min(1),
  resumed: z.boolean(),
  permission: z.object({ from: PermissionMode, to: PermissionMode }).nullable(),
  handoff: SwitchHandoff,
  origin: z.enum(['switch', 'rewind', 'fork'])
})

/** One row per switch, numbered from 1 in the order written. */
export function switchItemIdentity(ordinal: number): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `switch:${ordinal}` }
}

const REWIND_UNDO_PREFIX = 'rewind-undo:'

/** The switch row an undo writes, named by the rewind it takes back. */
export function rewindUndoItemIdentity(operationId: string): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `${REWIND_UNDO_PREFIX}${operationId}` }
}

export function isRewindUndoItemIdentity(identity: AgentJournalItemIdentity): boolean {
  return identity.provider === 'quirky' && identity.clientMessageId.startsWith(REWIND_UNDO_PREFIX)
}

/** The name a switch row shows for an agent when the caller has no catalog of its own. */
export function switchItemAgentLabel(agent: StructuredAgentId): string {
  const label: unknown = Object.getOwnPropertyDescriptor(AI_VAULT_AGENT_LABELS, agent)?.value
  return typeof label === 'string' ? label : agent
}

/** The status text an older client, and the phone's plain projection, draws for a switch. */
export function switchItemDowngradeText(
  item: Pick<AgentJournalSwitchItem, 'fromAgent' | 'toAgent'>,
  agentLabel: (agent: StructuredAgentId) => string
): string {
  return `Switched ${agentLabel(item.fromAgent)} → ${agentLabel(item.toAgent)}`
}
