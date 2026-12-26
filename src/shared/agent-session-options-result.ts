import type { AgentSessionInteractionMode } from './agent-session-interaction-mode'
import type { AgentJournalCursor } from './agent-session-journal-types'
import type { AgentSessionConversationCommand } from './agent-session-conversation-command'
import type { AgentSessionContextUsage } from './agent-session-context-usage'
import type { AgentSessionRewindSupport } from './agent-session-rewind'
import type {
  AgentSessionFastModeState,
  AgentSessionFastModeSupport,
  AgentSessionModelOption
} from './agent-session-wire'

/** Provider-reported choices and effective next-turn values. Additive read-only
 *  surface so older hosts can reject it without changing structured v1 writes. */
export type AgentSessionOptionsResult = {
  rewind?: AgentSessionRewindSupport
  conversationCommands?: readonly AgentSessionConversationCommand[]
  /** Present only where this session writes context facts to its turn rows.
   *  `current` is the newest of each part the whole journal records, for a
   *  client whose loaded page starts after the row that carries it. */
  contextUsage?: { current: AgentSessionContextUsage; contextFloor?: AgentJournalCursor }
  /** This session takes image attachments. Absent = unknown (an older host). */
  acceptsImages?: boolean
  /** A running provider can narrow the host’s at-rest mode support. */
  offersInteractionMode?: boolean
  /** The chat is held to reading for good, so it takes no other mode. Absent from an older host,
   *  which refuses the pick instead. */
  isReadOnly?: true
  models: AgentSessionModelOption[]
  /** The `models` ids the agent's own finished listing names, excluding host-added rows and
   *  unverified launch-only rows. Absent: nothing verified, as from an older host. */
  listedModelIds?: string[]
  /** Session/account/transport support. Absent means unknown, never unsupported. */
  fastModeSupport?: AgentSessionFastModeSupport
  /** Set when this session is or was another chat's peer; `retired` once Start fresh, a rewind or
   *  a fork ended it, `delegated` when it works on one task of that chat and takes no consults.
   *  Absent from an older host, which reads as not a peer. */
  peer?: {
    leadSessionId: string
    name: string
    peerKey: string
    retired: boolean
    delegated?: boolean
  } | null
  current: {
    model?: string
    effort?: string
    /** Canonical preference for the next turn. Explicit false is meaningful. */
    fastMode?: boolean
    /** Next-turn service tier id where the model lists `serviceTiers`; `default` is standard. */
    serviceTier?: string
    /** The permission mode a start runs now; absent from a host or agent with no picker. */
    permissionMode?: string
    interactionMode?: AgentSessionInteractionMode
    /** Provider-reported effective routing, distinct from the next-turn preference. */
    fastModeState?: AgentSessionFastModeState
    /**
     * Option ids whose value the provider reported back, not merely accepted.
     * Optional: a host that predates it sends nothing and the client keeps
     * treating the value as unconfirmed, which is what it was before.
     */
    confirmed?: readonly string[]
    /** Values a catalog default supplied, not the chat's intent or its provider's report. Absent
     *  from an older host, whose answer a client reads as it always has. */
    defaulted?: readonly ('model' | 'effort')[]
  }
}
