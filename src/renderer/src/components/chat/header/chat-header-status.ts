import type { StructuredAgentSubagentRoster } from '../../../../../shared/structured-agent-session-subagent-roster'
import type { ChatHeaderStatus } from './ChatHeader'

/** What the header says a chat is doing: working, waiting on the person, or at rest. */
export function chatHeaderStatus(chat: {
  isWorking: boolean
  workingStartedAt: number | null | undefined
  waiting: boolean
  /** The chat has a turn the person began. */
  answered: boolean
  roster: StructuredAgentSubagentRoster
}): ChatHeaderStatus {
  if (chat.isWorking) {
    return { kind: 'working', startedAt: chat.workingStartedAt ?? null }
  }
  if (chat.waiting) {
    return { kind: 'waiting' }
  }
  let agentsRunning = 0
  for (const { entry } of chat.roster.values()) {
    agentsRunning += entry.state === 'working' ? 1 : 0
  }
  return { kind: chat.answered ? 'done' : 'ready', agentsRunning }
}
