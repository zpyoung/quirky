import {
  agentStatusAuthorityObservedAt,
  type AgentStatusEntry
} from '../../shared/agent-status-types'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../shared/codex-async-question-input'
import type { RuntimePtyWorktreeRecord } from './runtime-terminal-state-records'

/** Codex's title stays working while its async question waits; only the hook sees the question.
 *  The hold covers only the working stretch the question was asked in: once the title leaves
 *  working and comes back, the question was skipped or answered where no hook reports it. */
export function codexAsyncQuestionOutlivesWorkingTitle(
  status: AgentStatusEntry,
  pty: RuntimePtyWorktreeRecord
): boolean {
  const askedAt = agentStatusAuthorityObservedAt(status)
  return (
    status.state === 'waiting' &&
    status.toolName === CODEX_ASYNC_QUESTION_TOOL &&
    status.interactivePrompt != null &&
    pty.lastAgentStatus === 'working' &&
    askedAt > (pty.providerGenerationResetAtEpochMs ?? 0) &&
    (pty.lastAgentStatusStartedAtEpochMs ?? 0) <= askedAt
  )
}
