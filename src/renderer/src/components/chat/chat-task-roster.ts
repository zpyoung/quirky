import { createContext, useContext, useMemo } from 'react'
import { translate } from '@/i18n/i18n'
import { agentJournalItemSubagentId } from '../../../../shared/agent-session-journal-producer'
import type { AgentSessionBackgroundTask } from '../../../../shared/agent-session-wire'
import { normalizeSubagentState } from '../../../../shared/native-chat-subagent-summary'
import {
  buildNativeChatTaskRoster,
  nativeChatBackgroundTaskReport,
  nativeChatSubagentTaskState,
  type NativeChatTaskReport,
  type NativeChatTaskRoster,
  type NativeChatTaskRow
} from '../../../../shared/native-chat-task-roster'
import type { StructuredAgentSubagentRoster } from '../../../../shared/structured-agent-session-subagent-roster'
import type { StructuredPromptItem } from '../native-chat/use-structured-agent-session'
import type { ChatTranscriptSource } from './chat-transcript-plan'
import type { ChatTurn } from './chat-turns'
import { ChatSubagentDetailsContext } from './panels/chat-subagent-details-context'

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

function sourceSubagentId(source: ChatTranscriptSource | undefined): string | null {
  if (source?.kind === 'call') {
    return agentJournalItemSubagentId(source.call)
  }
  return source?.kind === 'block' && 'item' in source.block
    ? agentJournalItemSubagentId(source.block.item)
    : null
}

/** The name a work run's head gives the subagent whose work it is: its task row's label, else its
 *  details entry's, else a generic one. Null for the session's own agent. A run never crosses
 *  producers, so its first step names the run's. */
export function useChatWorkRunProducerLabel(
  stepKeys: readonly string[],
  sources: ReadonlyMap<string, ChatTranscriptSource>
): string | null {
  const tasks = useChatTaskRosterEnv()
  const details = useContext(ChatSubagentDetailsContext)
  const first = stepKeys[0]
  const id = sourceSubagentId(first === undefined ? undefined : sources.get(first))
  if (id === null) {
    return null
  }
  return (
    tasks?.roster.tasks.get(id)?.label ??
    details?.details.get(id)?.entry?.label ??
    translate('components.native-chat.subagents.unnamed', 'Subagent')
  )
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
      ...(entry.merged === true ? { merged: true } : {}),
      ...(entry.startedAt === undefined ? {} : { startedAt: entry.startedAt }),
      ...(entry.settledAt === undefined ? {} : { settledAt: entry.settledAt })
    })),
    ...backgroundTasks.settledTasks.map(nativeChatBackgroundTaskReport),
    ...backgroundTasks.tasks.map(nativeChatBackgroundTaskReport)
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
