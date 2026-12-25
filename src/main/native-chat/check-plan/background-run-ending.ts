// How a command an agent left running in the background ended. Its call answers at once, so only
// the task's own row can say.

import type {
  AgentJournalItemBody,
  AgentJournalToolCallItem
} from '../../../shared/agent-session-journal-types'
import { isRecord } from '../../../shared/agent-status-child-work-value-guards'
import {
  backgroundTaskBlocks,
  isSettledBackgroundTaskState
} from '../../../shared/native-chat-background-task-row'
import type { NativeChatBackgroundTaskBlock } from '../../../shared/native-chat-types'

/** Agents move a command there by themselves or for a person, and then only the answer says so. */
const MOVED = /^(?:Command\b[^\n]{0,200}\bbackground(?:ed)?\b|Not started: )/
const EXIT_CODE = /\bexit code (\d{1,3})\)?\.?$/

export function holdsBackgroundTask(body: AgentJournalItemBody): boolean {
  return body.kind === 'message' && backgroundTaskBlocks(body.blocks).length > 0
}

function isTaskOf(
  { parentToolUseId, taskId }: NativeChatBackgroundTaskBlock,
  { callId, output }: AgentJournalToolCallItem
): boolean {
  return parentToolUseId === undefined
    ? MOVED.test(output?.head ?? '') && output?.head.includes(taskId) === true
    : parentToolUseId === callId
}

function endingOf(
  call: AgentJournalToolCallItem,
  { state, summary, error }: NativeChatBackgroundTaskBlock
): AgentJournalToolCallItem {
  const printed = EXIT_CODE.exec(summary?.trim() ?? '') ?? EXIT_CODE.exec(error?.trim() ?? '')
  const { output: _launch, ...launched } = call
  const ended = { ...launched, ...(printed ? { exitCode: Number(printed[1]) } : {}) }
  switch (state) {
    case 'done':
      return { ...ended, state: 'completed' }
    case 'blocked':
      return { ...ended, state: 'failed' }
    case 'idle':
      return { ...ended, state: 'failed', endedAs: 'interrupted' }
    default:
      return { ...ended, state: 'failed', endedAs: 'unverifiable' }
  }
}

/** The answered call as its command ended: itself when the agent waited for it, `running` until its
 *  task settles, and `untracked` when it went to the background and no row follows it. */
export function runEnding(
  call: AgentJournalToolCallItem,
  rows: readonly (AgentJournalItemBody | null)[]
): AgentJournalToolCallItem | 'running' | 'untracked' {
  const task = rows
    .flatMap((row) => (row?.kind === 'message' ? backgroundTaskBlocks(row.blocks) : []))
    .findLast((block) => isTaskOf(block, call))
  if (task) {
    return isSettledBackgroundTaskState(task.state) ? endingOf(call, task) : 'running'
  }
  const asked = isRecord(call.input) && call.input.run_in_background === true
  return call.state === 'completed' && (asked || MOVED.test(call.output?.head ?? ''))
    ? 'untracked'
    : call
}
