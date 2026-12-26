import type { AgentSessionRecord } from '../../shared/agent-session-record'
import type { CorrectionSpending } from './check-plan/check-corrections'

type ReplacedChat = Pick<AgentSessionRecord, 'sessionId' | 'location' | 'provider' | 'options'>

/** A chat that is about to be made on the bill of the one it replaces. Call exactly one of these. */
export type PaidChat = { started: () => void; notStarted: () => void }

/** What a chat asks whoever pays for it, when that isn't the person who reads it. */
export type ChatPayer = CorrectionSpending & {
  /** Why the chat's agent may start no other agent now; null when it may, or when nobody else pays. */
  startRefusal: (sessionId: string) => Promise<string | null>
  /** A person goes on with the chat's request in a new one, which no payer can refuse them. */
  replacedBy: (chat: ReplacedChat, successorId: string) => Promise<PaidChat | null>
}
