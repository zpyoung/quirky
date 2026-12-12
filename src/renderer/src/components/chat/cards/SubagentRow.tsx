import { useContext } from 'react'
import { Bot, ChevronRight, CircleAlert } from 'lucide-react'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { useNow } from '@/hooks/use-now'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { useChatAppearanceScopeProps } from '../chat-appearance-style'
import { nativeChatSubagentPreview } from '../../../../../shared/native-chat-subagent-details'
import { formatSubagentTokens } from '../../../../../shared/native-chat-subagent-group-header'
import { normalizeSubagentState } from '../../../../../shared/native-chat-subagent-summary'
import { formatNativeChatDuration } from '../../../../../shared/native-chat-turn-status'
import type {
  NativeChatSubagentEntry,
  NativeChatSubagentState
} from '../../../../../shared/native-chat-types'
import {
  isNativeChatTaskActive,
  NATIVE_CHAT_TASK_COPY,
  type NativeChatTaskRow,
  type NativeChatTaskState
} from '../../../../../shared/native-chat-task-roster'
import { ChatSubagentDetailsContext } from '../panels/chat-subagent-details-context'
import { KIND_ICONS } from '../session/BackgroundTasksStrip'

function stateWord(state: NativeChatSubagentState): string {
  switch (state) {
    case 'working':
      return translate('components.chat.cards.agentStateWorking', 'working')
    case 'idle':
      return translate('components.chat.cards.agentStateIdle', 'idle')
    case 'completed':
      return translate('components.chat.cards.agentStateCompleted', 'completed')
    case 'failed':
      return translate('components.chat.cards.agentStateFailed', 'failed')
    case 'stopped':
      return translate('components.chat.cards.agentStateStopped', 'stopped')
    case 'unverifiable':
      return translate('components.chat.cards.agentStateLostContact', 'lost contact')
  }
}

/** A task's state as its card row says it. */
export function taskStateWord(state: NativeChatTaskState): string {
  return translate(`components.chat.cards.taskState.${state}`, NATIVE_CHAT_TASK_COPY.state[state])
}

function taskStateTone(state: NativeChatTaskState): string {
  switch (state) {
    case 'working':
      return 'text-agent-working'
    case 'needs-you':
      return 'text-agent-question-text'
    case 'failed':
      return 'text-agent-failed'
    case 'done':
    case 'merged':
      return 'text-agent-done'
    case 'unverifiable':
      return 'text-chat-warning'
    case 'idle':
    case 'stopped':
      return 'text-muted-foreground'
  }
}

export function SubagentElapsed({ start, end }: { start: number; end: number | null }) {
  const now = useNow(1_000, end === null)
  return <>{formatNativeChatDuration(((end ?? now) - start) / 1_000)}</>
}

export function SubagentFacts({ entry }: { entry: NativeChatSubagentEntry }) {
  const state = normalizeSubagentState(entry.state)
  const end = state === 'working' ? null : entry.settledAt
  return (
    <>
      {stateWord(state)}
      {entry.startedAt !== undefined && end !== undefined ? (
        <>
          {' '}
          · <SubagentElapsed start={entry.startedAt} end={end} />
        </>
      ) : null}
      {entry.tokens !== undefined
        ? ` · ${translate('components.chat.cards.agentTokens', '{{tokens}} tokens', { tokens: formatSubagentTokens(entry.tokens) })}`
        : null}
    </>
  )
}

const ROW = 'flex min-w-0 w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm'
const ROW_BUTTON =
  'hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'

/**
 * A subagent's row. Given its task-roster row, it shows the roster's state (a subagent waiting
 * on a prompt needs you) and selecting it opens that prompt or the subagent's detail.
 */
export function SubagentRow({
  entry,
  task,
  onSelect
}: {
  entry: NativeChatSubagentEntry
  task?: NativeChatTaskRow
  onSelect?: (task: NativeChatTaskRow, opener: HTMLElement) => void
}) {
  const context = useContext(ChatSubagentDetailsContext)
  const scope = useChatAppearanceScopeProps('space-y-1.5 text-xs')
  const state = normalizeSubagentState(entry.state)
  const needsYou = task?.state === 'needs-you'
  const { model, role, tool, reply } = nativeChatSubagentPreview(
    entry,
    context?.details.get(entry.id)
  )
  const hint = tool ?? reply
  const contents = (
    <>
      {needsYou ? (
        <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-agent-question" aria-hidden />
      ) : (
        <Bot
          className={cn(
            'mt-0.5 size-3.5 shrink-0 text-muted-foreground',
            state === 'working' && 'text-(--agent-working)',
            state === 'failed' && 'text-destructive',
            state === 'unverifiable' && 'text-chat-warning',
            task?.state === 'merged' && 'text-agent-done'
          )}
          aria-hidden
        />
      )}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <span className="min-w-0 truncate font-medium">{entry.label}</span>
          {model && <span className="min-w-0 truncate text-xs text-muted-foreground">{model}</span>}
        </span>
        {hint && <span className="block truncate text-xs text-muted-foreground">{hint}</span>}
      </span>
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
        {task && (needsYou || task.state === 'merged') ? (
          <span className={taskStateTone(task.state)}>{taskStateWord(task.state)}</span>
        ) : (
          <SubagentFacts entry={entry} />
        )}
      </span>
    </>
  )
  const open = (opener: HTMLElement): void => {
    if (task && onSelect) {
      onSelect(task, opener)
    } else {
      context?.open(entry.id, opener)
    }
  }
  return (
    <li data-agent-state={state} data-task-state={task?.state}>
      {context || (task && onSelect) ? (
        <HoverCard>
          <HoverCardTrigger asChild>
            <button
              type="button"
              className={cn(ROW, ROW_BUTTON)}
              onClick={(event) => open(event.currentTarget)}
            >
              {contents}
              <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            </button>
          </HoverCardTrigger>
          <HoverCardContent side="top" align="start" {...scope}>
            <p className="font-medium [overflow-wrap:anywhere]">{entry.label}</p>
            {role || model ? (
              <p className="text-muted-foreground">{[role, model].filter(Boolean).join(' · ')}</p>
            ) : null}
            {hint ? <p className="line-clamp-6 [overflow-wrap:anywhere]">{hint}</p> : null}
          </HoverCardContent>
        </HoverCard>
      ) : (
        <div className={ROW}>{contents}</div>
      )}
    </li>
  )
}

/** A background task the turn started, on its card: its kind, its name and its state. Selecting
 *  one opens the prompt it waits on, else its row in the strip above the composer while it runs. */
export function TaskRow({
  task,
  onSelect
}: {
  task: NativeChatTaskRow
  onSelect?: (task: NativeChatTaskRow, opener: HTMLElement) => void
}): React.JSX.Element {
  const Icon = task.state === 'needs-you' ? CircleAlert : KIND_ICONS[task.taskKind ?? 'unknown']
  const contents = (
    <>
      <Icon
        className={cn(
          'mt-0.5 size-3.5 shrink-0 text-muted-foreground',
          task.state === 'needs-you' && 'text-agent-question'
        )}
        aria-hidden
      />
      <span className="min-w-0 flex-1 truncate font-medium">{task.label}</span>
      <span className={cn('shrink-0 text-xs', taskStateTone(task.state))}>
        {taskStateWord(task.state)}
      </span>
    </>
  )
  return (
    <li data-task-state={task.state}>
      {onSelect && (task.promptId !== undefined || isNativeChatTaskActive(task.state)) ? (
        <button
          type="button"
          className={cn(ROW, ROW_BUTTON)}
          onClick={(event) => onSelect(task, event.currentTarget)}
        >
          {contents}
        </button>
      ) : (
        <div className={ROW}>{contents}</div>
      )}
    </li>
  )
}
