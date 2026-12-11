// What selecting a task on the phone opens, and the detail a subagent's row shows, read the same
// way by the task card and the strip above the composer.

import { createContext, useCallback, useState } from 'react'
import {
  nativeChatSubagentPreview,
  type NativeChatSubagentDetails
} from '../../../src/shared/native-chat-subagent-details'
import {
  isNativeChatTaskActive,
  type NativeChatTaskRow
} from '../../../src/shared/native-chat-task-roster'
import type {
  NativeChatSubagentEntry,
  NativeChatSubagentState
} from '../../../src/shared/native-chat-types'

/** A task waiting on a prompt opens that prompt; any other running task opens its detail. */
export type MobileNativeChatTaskOpening =
  | { kind: 'prompt'; promptId: string }
  | { kind: 'detail'; taskId: string }

/**
 * What selecting `task` opens, as desktop decides: its pending prompt first, else, while it runs,
 * its row in the strip above the composer (a subagent's with its detail beneath it). Null for a
 * settled task with no prompt, whose card row already says all the host reports about it.
 */
export function mobileNativeChatTaskOpening(
  task: Pick<NativeChatTaskRow, 'id' | 'state' | 'promptId'>
): MobileNativeChatTaskOpening | null {
  if (task.promptId !== undefined) {
    return { kind: 'prompt', promptId: task.promptId }
  }
  return isNativeChatTaskActive(task.state) ? { kind: 'detail', taskId: task.id } : null
}

/** A task selected on its card, whose row the strip opens to. Each selection is a new object, so
 *  selecting the same task again opens the strip again. */
export type MobileNativeChatTaskReveal = { taskId: string }

/** What selecting a task on its card does; null where the chat offers no selection. */
export const MobileNativeChatTaskSelectContext = createContext<
  ((task: NativeChatTaskRow) => void) | null
>(null)

/**
 * The chat's task selection: `select` opens a task's pending prompt through `onOpenPrompt`, else
 * names it in `revealed` for the strip above the composer to open to.
 */
export function useMobileNativeChatTaskSelection(
  onOpenPrompt: ((promptId: string) => void) | undefined
): {
  select: (task: NativeChatTaskRow) => void
  revealed: MobileNativeChatTaskReveal | null
} {
  const [revealed, setRevealed] = useState<MobileNativeChatTaskReveal | null>(null)
  const select = useCallback(
    (task: NativeChatTaskRow) => {
      const opening = mobileNativeChatTaskOpening(task)
      if (opening?.kind === 'prompt') {
        onOpenPrompt?.(opening.promptId)
      } else if (opening) {
        setRevealed({ taskId: opening.taskId })
      }
    },
    [onOpenPrompt]
  )
  return { select, revealed }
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
