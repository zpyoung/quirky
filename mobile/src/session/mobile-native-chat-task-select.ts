// What selecting a task on the phone opens, and the detail a subagent's row shows, read the same
// way by the task card and the strip above the composer.

import {
  nativeChatSubagentPreview,
  type NativeChatSubagentDetails
} from '../../../src/shared/native-chat-subagent-details'
import type { NativeChatTaskRow } from '../../../src/shared/native-chat-task-roster'
import type {
  NativeChatSubagentEntry,
  NativeChatSubagentState
} from '../../../src/shared/native-chat-types'

/** A task waiting on a prompt opens that prompt; any other subagent opens its detail. */
export type MobileNativeChatTaskOpening =
  | { kind: 'prompt'; promptId: string }
  | { kind: 'detail'; taskId: string }

/**
 * What selecting `task` opens, as desktop's strip decides: its pending prompt first, else a
 * subagent's detail. Null for a background task with no prompt, whose row already says all the
 * host reports about it.
 */
export function mobileNativeChatTaskOpening(
  task: Pick<NativeChatTaskRow, 'id' | 'kind' | 'promptId'>
): MobileNativeChatTaskOpening | null {
  if (task.promptId !== undefined) {
    return { kind: 'prompt', promptId: task.promptId }
  }
  return task.kind === 'agent' ? { kind: 'detail', taskId: task.id } : null
}

/** The subagent state a roster row's dot and clock read. */
export function nativeChatTaskSubagentState(task: NativeChatTaskRow): NativeChatSubagentState {
  switch (task.state) {
    case 'working':
    case 'needs-you':
      return 'working'
    case 'done':
    case 'merged':
      return 'completed'
    case 'idle':
    case 'failed':
    case 'stopped':
    case 'unverifiable':
      return task.state
  }
}

/** A roster row as the subagent entry its detail is read from. */
export function nativeChatTaskSubagentEntry(task: NativeChatTaskRow): NativeChatSubagentEntry {
  return {
    id: task.id,
    label: task.label,
    state: nativeChatTaskSubagentState(task),
    ...(task.startedAt === undefined ? {} : { startedAt: task.startedAt }),
    ...(task.settledAt === undefined ? {} : { settledAt: task.settledAt })
  }
}

/** A subagent's detail lines: its role and model, then what it is doing or last said. */
export function mobileNativeChatSubagentDetailLines(
  agent: NativeChatSubagentEntry,
  details: NativeChatSubagentDetails | undefined
): { facts: string; hint: string | undefined } {
  const { model, role, tool, reply } = nativeChatSubagentPreview(agent, details)
  return { facts: [role, model].filter(Boolean).join(' · '), hint: tool ?? reply }
}
