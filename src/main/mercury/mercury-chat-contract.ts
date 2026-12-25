// What a Mercury chat promises its callers and needs from its client: the live connection it
// attaches on, how a send settles, and the refusals a caller can act on.

import type { MercuryChatUpdate, MercuryReceipt } from './mercury-chat-projection'
import type { MercuryPolicyGrant } from './mercury-execution-policy'
import type { MercuryNativeConnection } from './mercury-native-connection'
import type { MercuryOwnerLease } from './mercury-owner-lease'
import type { MercuryProfileRef } from './mercury-profile-store'
import type { MercurySessionStore } from './mercury-session-store'

/** The owner refuses prompts above 256 KiB; Quirky refuses them first. */
export const MERCURY_MAX_PROMPT_BYTES = 256 * 1024

export type MercuryLive = {
  lease: MercuryOwnerLease
  connection: MercuryNativeConnection
  /** Increments with every connection, so work begun on an older one stands down. */
  token: number
}

export type MercuryChatAvailability =
  | { state: 'attached' }
  | { state: 'detached' }
  | { state: 'unavailable'; reason: string }

export type MercurySubmitOutcome =
  | { state: 'admitted'; submissionId: string; receipt: MercuryReceipt }
  | { state: 'rejected'; submissionId: string; reason: string }
  /** No answer arrived. The submission keeps its id and is reconciled, never resent blindly. */
  | { state: 'unconfirmed'; submissionId: string }

export class MercuryStalePromptError extends Error {
  constructor() {
    super('That request is no longer waiting for an answer, so nothing was sent.')
  }
}

export class MercuryChatUnavailableError extends Error {
  constructor(readonly reason: string) {
    super(`This Mercury chat can't take that now (${reason}).`)
  }
}

export type MercuryChatViewer = (updates: MercuryChatUpdate[]) => void

export type MercuryChatHost = {
  /** The live connection, connecting or reconnecting as needed. */
  live(): Promise<MercuryLive>
  /** The current live connection, if one is up, without starting anything. */
  current(): MercuryLive | null
  store: MercurySessionStore
  grant: MercuryPolicyGrant
  /** Plans each bind of one chat when the client has a binder; otherwise every chat binds `grant`. */
  planBind?: (input: {
    chatKey: string
    sessionId: string
    live: MercuryLive
  }) => Promise<MercuryBindPlan | null>
  /** Ends every tool-bridge binding of one chat, so a call already at the bridge can't run on it. */
  revokeTools?: (chatKey: string) => Promise<void>
  onSettlementChanged(): void
  now(): number
}

/** One bind of one chat: its grant, and the authenticated MCP session the bind carries, if any. */
export type MercuryBindPlan = {
  grant: MercuryPolicyGrant
  mcpSession?: { endpoint: string; capability: string }
  /** Told whether the owner proved it holds exactly this binding; anything else revokes it. */
  settle(proven: boolean): void
  /** Whether opening the chat may keep this bind: Quirky still serves the MCP session it carried,
   *  or it carried none and the chat still has no tools. Absent, it is always kept. */
  stands?(): boolean
}

export type MercuryChatBinder = (input: {
  ref: MercuryProfileRef
  chatKey: string
  sessionId: string
  live: MercuryLive
}) => Promise<MercuryBindPlan | null>
