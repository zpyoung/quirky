import { createContext, useContext, useMemo } from 'react'
import { agentJournalItemSubagentId } from '../../../../shared/agent-session-journal-producer'
import type { AgentSessionBackgroundTask } from '../../../../shared/agent-session-wire'
import { normalizeSubagentState } from '../../../../shared/native-chat-subagent-summary'
import {
  buildNativeChatTaskRoster,
  nativeChatBackgroundTaskState,
  nativeChatSubagentTaskState,
  type NativeChatTaskReport,
  type NativeChatTaskRoster,
  type NativeChatTaskRow
} from '../../../../shared/native-chat-task-roster'
import type { StructuredAgentSubagentRoster } from '../../../../shared/structured-agent-session-subagent-roster'
import type { StructuredPromptItem } from '../native-chat/use-structured-agent-session'
import type { ChatTurn } from './chat-turns'

/** A selected background task, whose row the strip above the composer opens to. Each selection
 *  is a new object, so selecting the same task again opens it again. */
export type ChatTaskReveal = { taskId: string }

/** The chat's task roster, and what selecting one of its tasks does. */
export type ChatTaskRosterEnv = {
  roster: NativeChatTaskRoster
  /** Opens the task's pending prompt when it waits on one, else its detail: a subagent's sheet,
   *  or a background task's row in the strip above the composer. */
  select: (task: NativeChatTaskRow, opener: HTMLElement) => void
  /** The background task the reader last selected, for the strip to open to. */
  revealed?: ChatTaskReveal | null
}

export const ChatTaskRosterContext = createContext<ChatTaskRosterEnv | null>(null)

export function useChatTaskRosterEnv(): ChatTaskRosterEnv | null {
  return useContext(ChatTaskRosterContext)
}

/** Scrolls the band's prompt (its `data-chat-prompt-id` holder) into view and focuses its first
 *  control. False when the band does not hold it. */
export function focusChatPrompt(root: ParentNode, promptId: string): boolean {
  const prompt = [...root.querySelectorAll<HTMLElement>('[data-chat-prompt-id]')].find(
    (element) => element.dataset.chatPromptId === promptId
  )
  if (!prompt) {
    return false
  }
  prompt.scrollIntoView({ block: 'nearest' })
  const control = prompt.querySelector<HTMLElement>('button:not([disabled]), [tabindex="0"]')
  ;(control ?? prompt).focus({ preventScroll: true })
  return true
}

function backgroundReport(task: AgentSessionBackgroundTask): NativeChatTaskReport {
  return {
    id: task.id,
    kind: 'task',
    taskKind: task.kind,
    label: task.description ?? task.name ?? '',
    state: nativeChatBackgroundTaskState(task.state),
    ...(task.startedAt === undefined ? {} : { startedAt: task.startedAt })
  }
}

/**
 * The roster the task cards and the strip read: every report the turns' cards hold, the subagent
 * roster and background tasks the host holds now, and the open prompts by the subagent that asked.
 */
export function chatTaskRoster({
  turns,
  subagents,
  backgroundTasks,
  prompts
}: {
  turns: readonly ChatTurn[]
  subagents: StructuredAgentSubagentRoster
  backgroundTasks: {
    tasks: readonly AgentSessionBackgroundTask[]
    settledTasks: readonly AgentSessionBackgroundTask[]
  }
  prompts: readonly StructuredPromptItem[]
}): NativeChatTaskRoster {
  const live: NativeChatTaskReport[] = [
    ...[...subagents.values()].map(({ entry }): NativeChatTaskReport => ({
      id: entry.id,
      kind: 'agent',
      label: entry.label,
      state: nativeChatSubagentTaskState(normalizeSubagentState(entry.state)),
      ...(entry.startedAt === undefined ? {} : { startedAt: entry.startedAt }),
      ...(entry.settledAt === undefined ? {} : { settledAt: entry.settledAt })
    })),
    ...backgroundTasks.settledTasks.map(backgroundReport),
    ...backgroundTasks.tasks.map(backgroundReport)
  ]
  return buildNativeChatTaskRoster({
    sightings: turns.flatMap((turn) =>
      turn.blocks.flatMap((block) => (block.type === 'agents' ? block.tasks : []))
    ),
    live,
    prompts: prompts.flatMap((prompt) => {
      const taskId = agentJournalItemSubagentId(prompt)
      return taskId === null ? [] : [{ promptId: prompt.itemId, taskId }]
    })
  })
}

export function useChatTaskRoster(
  args: Parameters<typeof chatTaskRoster>[0]
): NativeChatTaskRoster {
  const { turns, subagents, backgroundTasks, prompts } = args
  const { tasks, settledTasks } = backgroundTasks
  return useMemo(
    () => chatTaskRoster({ turns, subagents, backgroundTasks: { tasks, settledTasks }, prompts }),
    [turns, subagents, tasks, settledTasks, prompts]
  )
}
