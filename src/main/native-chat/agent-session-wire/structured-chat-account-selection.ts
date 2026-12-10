import type { LegacyAgentSessionAccountHome } from '../../../shared/agent-session-account-home'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'

export type StructuredChatAccountSelection = {
  /** Only this execution host's account selection. Null keeps the chat's own route. */
  resolve(record: AgentSessionRecord): LegacyAgentSessionAccountHome | null
  validate(record: AgentSessionRecord, home: LegacyAgentSessionAccountHome): Promise<void>
  antigravity?: {
    readLaunched(
      sessionId: string,
      fence: number
    ): { accountKey: string | null; generation: string } | null
    readSelected(): Promise<string | null>
  }
}
