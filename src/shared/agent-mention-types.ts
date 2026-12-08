// What the `agentMention.*` RPC methods answer with. A client reads these to complete `@` and to
// show where a ping went; the host is the only writer.

/** Host-advertised: the host serves `agentMention.list`, `agentMention.rename` and `agentMention.send`. */
export const AGENT_MENTION_RUNTIME_CAPABILITY = 'agent-mention.v1' as const

export type AgentMentionTargetKind = 'structured' | 'terminal'

/** One agent a ping can reach. */
export type AgentMentionTarget = {
  handle: string
  kind: AgentMentionTargetKind
  /** The conversation's Quirky session id (its `/clear` lineage root); null for a terminal agent. */
  sessionId: string | null
  /** The session the chat runs in now, which a `/clear` changes; null for a terminal agent. */
  liveSessionId: string | null
  terminalHandle: string | null
  agent: string | null
  /** The conversation name or terminal title, when there is one. */
  name: string | null
  workspaceId: string | null
}

export type AgentMentionOrigin = 'user' | 'agent'

/**
 * `accepted` / `pending`: the target's turn send outcome. `queued`: the target was busy and holds
 * the ping as a queued card. `shown`: a display-only reply was written into the origin chat.
 */
export type AgentMentionDelivery = 'accepted' | 'pending' | 'queued' | 'shown'

export type AgentMentionListResult = { agents: AgentMentionTarget[] }

export type AgentMentionRenameResult = { target: AgentMentionTarget }

export type AgentMentionSendResult = {
  pingId: string
  hop: number
  origin: AgentMentionOrigin
  to: AgentMentionTarget
  delivery: AgentMentionDelivery
}

export const AGENT_MENTION_ERROR_CODES = {
  handleInvalid: 'mention_handle_invalid',
  handleReserved: 'mention_handle_reserved',
  handleTaken: 'mention_handle_taken',
  handleUnknown: 'mention_handle_unknown',
  targetUnreachable: 'mention_target_unreachable',
  targetUnsupported: 'mention_target_unsupported',
  self: 'mention_self',
  textEmpty: 'mention_text_empty',
  senderUnknown: 'mention_sender_unknown',
  replyUnknown: 'mention_reply_unknown',
  loopGuard: 'mention_loop_guard',
  rateLimited: 'mention_rate_limited',
  undelivered: 'mention_undelivered'
} as const

export type AgentMentionErrorCode =
  (typeof AGENT_MENTION_ERROR_CODES)[keyof typeof AGENT_MENTION_ERROR_CODES]

const PING_ID_PATTERN = /^ping_[A-Za-z0-9_-]{8,64}$/

export function isAgentMentionPingId(value: unknown): value is string {
  return typeof value === 'string' && PING_ID_PATTERN.test(value)
}
