import { z } from 'zod'
import { AGENT_MENTION_TEXT_MAX_LENGTH } from '../agent-session-mention-item'

const Id = z.string().min(1).max(512)
const HandleInput = z.string().min(1).max(64)

/** `agentMention.list`: every agent a ping can reach on this host, optionally one workspace's. */
export const AgentMentionListParams = z.object({ workspaceId: Id.optional() }).strict()

/** `agentMention.rename`: a chat by its session id, or a terminal agent by its handle. */
export const AgentMentionRenameParams = z.union([
  z.object({ sessionId: Id, handle: HandleInput }).strict(),
  z.object({ terminalHandle: Id, handle: HandleInput }).strict()
])

/**
 * `agentMention.send`. A caller resolved to its session at the dispatch entry, or one naming
 * `fromTerminal`, is an agent; one naming only `fromSessionId` is the person at that chat.
 */
export const AgentMentionSendParams = z
  .object({
    to: z.string().min(1).max(512),
    text: z.string().max(AGENT_MENTION_TEXT_MAX_LENGTH),
    replyTo: Id.optional(),
    fromSessionId: Id.optional(),
    fromTerminal: Id.optional(),
    pingId: Id.optional()
  })
  .strict()
