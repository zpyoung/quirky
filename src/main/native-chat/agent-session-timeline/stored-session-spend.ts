import { agentSessionSpend, type AgentSessionSpend } from '../../../shared/agent-session-spend'
import type Database from '../../sqlite/sync-database'
import { storedJournalItems } from '../agent-session-journal/stored-journal-items'

/** What the stored chat's turns say that it cost, whether or not anybody has it open. */
export function storedSessionSpend(db: Database.Database, sessionId: string): AgentSessionSpend {
  return agentSessionSpend(storedJournalItems(db, sessionId, ['"kind":"turn"', '"turnLifecycle"']))
}
