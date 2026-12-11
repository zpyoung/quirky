import { useContext, useEffect, useId, useRef, useState } from 'react'
import { Bot, CheckCircle2, ChevronRight, Loader2 } from 'lucide-react'
import {
  nativeChatSubagentGroupHeader,
  NATIVE_CHAT_SUBAGENT_GROUP_COPY,
  type NativeChatSubagentGroupSay
} from '../../../../../shared/native-chat-subagent-group-header'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/structured-agent-session-subagent-roster'
import {
  NATIVE_CHAT_TASK_COPY,
  nativeChatTaskCardSummary,
  type NativeChatTaskCard,
  type NativeChatTaskCardSummary
} from '../../../../../shared/native-chat-task-roster'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import type { AgentsCardWatch } from '../turn/use-agents-cards-on-screen'
import { ChatSubagentDetailsContext } from '../panels/chat-subagent-details-context'
import { useChatTaskRosterEnv, type ChatTaskRosterEnv } from '../chat-task-roster'
import { SubagentElapsed, SubagentRow, TaskRow } from './SubagentRow'

const NONE: readonly string[] = []

const say: NativeChatSubagentGroupSay = (id, values) => {
  const copy = NATIVE_CHAT_SUBAGENT_GROUP_COPY
  switch (id) {
    case 'startedOne':
      return translate('components.native-chat.subagents.startedOne', copy.startedOne)
    case 'startedN':
      return translate('components.native-chat.subagents.startedN', copy.startedN, values)
    case 'ranOne':
      return translate('components.native-chat.subagents.ranOne', copy.ranOne)
    case 'ranN':
      return translate('components.native-chat.subagents.ranN', copy.ranN, values)
    case 'tokens':
      return translate('components.native-chat.subagents.tokens', copy.tokens, values)
    case 'stateCompleted':
      return translate('components.native-chat.subagents.state.completed', copy.stateCompleted)
    case 'stateWorking':
      return translate('components.native-chat.subagents.state.working', copy.stateWorking)
    case 'stateWorkingCount':
      return translate(
        'components.native-chat.subagents.state.workingCount',
        copy.stateWorkingCount,
        values
      )
    case 'stateIdle':
      return translate('components.native-chat.subagents.state.idle', copy.stateIdle)
    case 'stateIdleCount':
      return translate(
        'components.native-chat.subagents.state.idleCount',
        copy.stateIdleCount,
        values
      )
    case 'stateFailed':
      return translate('components.native-chat.subagents.state.failed', copy.stateFailed)
    case 'stateFailedCount':
      return translate(
        'components.native-chat.subagents.state.failedCount',
        copy.stateFailedCount,
        values
      )
    case 'stateStopped':
      return translate('components.native-chat.subagents.state.stopped', copy.stateStopped)
    case 'stateStoppedCount':
      return translate(
        'components.native-chat.subagents.state.stoppedCount',
        copy.stateStoppedCount,
        values
      )
    case 'stateUnverifiable':
      return translate(
        'components.native-chat.subagents.state.unverifiable',
        copy.stateUnverifiable
      )
    case 'stateUnverifiableCount':
      return translate(
        'components.native-chat.subagents.state.unverifiableCount',
        copy.stateUnverifiableCount,
        values
      )
  }
}

function useWatchedCard(
  watch: AgentsCardWatch | undefined,
  agentIds: readonly string[]
): React.RefObject<HTMLDivElement | null> {
  const card = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const element = card.current
    if (watch && element) {
      return watch.track(element)
    }
    return undefined
  }, [watch])
  useEffect(() => {
    const element = card.current
    if (watch && element) {
      watch.setAgentIds(element, agentIds)
    }
  }, [watch, agentIds])
  return card
}

function cardHeadline(summary: NativeChatTaskCardSummary): string {
  const counts = { finished: summary.finished, total: summary.total }
  const progress =
    summary.merged > 0 && summary.merged === summary.finished
      ? translate('components.chat.cards.tasksMerged', NATIVE_CHAT_TASK_COPY.merged, counts)
      : translate('components.chat.cards.tasksFinished', NATIVE_CHAT_TASK_COPY.finished, counts)
  return [
    progress,
    ...(summary.needsYou > 0
      ? [
          translate('components.chat.cards.tasksNeedYou', NATIVE_CHAT_TASK_COPY.needsYou, {
            count: summary.needsYou
          })
        ]
      : []),
    ...(summary.failed > 0
      ? [
          translate('components.chat.cards.tasksFailed', NATIVE_CHAT_TASK_COPY.failed, {
            count: summary.failed
          })
        ]
      : [])
  ].join(' · ')
}

/** The subagents and background tasks one turn started, where it started them: a headline with
 *  progress and what needs you, then a row per task in the order each was first seen. Open while
 *  any task runs; each row shows the roster's state, which outlives the live roster. */
function TaskCard({
  card,
  tasks,
  agentIds,
  roster,
  watch
}: {
  card: NativeChatTaskCard
  tasks: ChatTaskRosterEnv
  agentIds: readonly string[]
  roster: StructuredAgentSubagentRoster
  watch?: AgentsCardWatch
}): React.JSX.Element {
  const summary = nativeChatTaskCardSummary(tasks.roster, card)
  const [chosen, setOpen] = useState<boolean | null>(null)
  const open = chosen ?? (summary.running > 0 || card.taskIds.length === 1)
  const listId = useId()
  const cardRef = useWatchedCard(watch, open ? agentIds : NONE)
  const context = useContext(ChatSubagentDetailsContext)
  const Lead = summary.running > 0 ? Loader2 : summary.failed > 0 ? Bot : CheckCircle2
  return (
    <div ref={cardRef} data-task-card={card.key}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen(!open)}
        className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-chat-foreground hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <Lead
          className={cn(
            'size-3.5 shrink-0',
            summary.running > 0
              ? 'animate-spin text-agent-working motion-reduce:animate-none'
              : summary.failed > 0
                ? 'text-chat-foreground-faint'
                : 'text-agent-done'
          )}
          aria-hidden
        />
        <span className="min-w-0 flex-1 truncate">
          {translate('components.chat.cards.tasksTitle', 'Tasks')}
          <span className="text-xs tabular-nums text-chat-foreground-faint">
            {` · ${cardHeadline(summary)}`}
          </span>
        </span>
        <ChevronRight
          className={cn(
            'size-3.5 shrink-0 text-chat-foreground-faint transition-transform motion-reduce:transition-none',
            open && 'rotate-90'
          )}
          aria-hidden
        />
      </button>
      {open ? (
        <ul id={listId} className="pl-4">
          {card.taskIds.map((id) => {
            const task = tasks.roster.tasks.get(id)
            if (!task) {
              return null
            }
            if (task.kind === 'task') {
              return <TaskRow key={id} task={task} onSelect={tasks.select} />
            }
            const entry = roster.get(id)?.entry ??
              context?.details.get(id)?.entry ?? { id, label: task.label, state: 'idle' as const }
            return <SubagentRow key={id} entry={entry} task={task} onSelect={tasks.select} />
          })}
        </ul>
      ) : null}
    </div>
  )
}

/**
 * The card for the tasks a turn started. Inside a chat with a task roster it lists the turn's
 * subagents and background tasks with their roster states; elsewhere the turn's subagents are one
 * disclosure and a lone subagent is its own row.
 */
export function AgentsCard({
  agentIds,
  roster,
  watch,
  turnKey
}: {
  agentIds: readonly string[]
  roster: StructuredAgentSubagentRoster
  watch?: AgentsCardWatch
  /** The turn the card sits in, which names its card in the task roster. */
  turnKey?: string
}): React.JSX.Element | null {
  const tasks = useChatTaskRosterEnv()
  const card = turnKey === undefined ? undefined : tasks?.roster.cards.get(turnKey)
  if (tasks && card) {
    return <TaskCard card={card} tasks={tasks} agentIds={agentIds} roster={roster} watch={watch} />
  }
  return <SubagentCard agentIds={agentIds} roster={roster} watch={watch} />
}

function SubagentCard({
  agentIds,
  roster,
  watch
}: {
  agentIds: readonly string[]
  roster: StructuredAgentSubagentRoster
  watch?: AgentsCardWatch
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const listId = useId()
  const folded = agentIds.length > 1
  const showsRows = !folded || open
  const cardRef = useWatchedCard(watch, showsRows ? agentIds : NONE)
  const context = useContext(ChatSubagentDetailsContext)
  if (agentIds.length === 0) {
    return null
  }
  const entries = agentIds.map(
    (id) =>
      roster.get(id)?.entry ??
      context?.details.get(id)?.entry ?? { id, label: id, state: 'idle' as const }
  )
  const summary = folded ? nativeChatSubagentGroupHeader(entries, say) : null
  return (
    <div ref={cardRef}>
      {summary && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => setOpen(!open)}
          className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-chat-foreground hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <Bot className="size-3.5 shrink-0 text-chat-foreground-faint" aria-hidden />
          <span className="min-w-0 flex-1">
            {summary.headline}
            <span className="text-xs tabular-nums text-chat-foreground-faint">
              {` · ${summary.verdict}${summary.alert ? ` +${summary.alert}` : ''}`}
              {summary.clockStartedAt !== null && (
                <>
                  {' '}
                  · <SubagentElapsed start={summary.clockStartedAt} end={summary.settledAt} />
                </>
              )}
              {summary.tokens && ` · ${summary.tokens}`}
            </span>
          </span>
          <ChevronRight
            className={cn(
              'size-3.5 shrink-0 text-chat-foreground-faint transition-transform motion-reduce:transition-none',
              open && 'rotate-90'
            )}
            aria-hidden
          />
        </button>
      )}
      {showsRows && (
        <ul id={listId} className={folded ? 'pl-4' : undefined}>
          {entries.map((entry) => (
            <SubagentRow key={entry.id} entry={entry} />
          ))}
        </ul>
      )}
    </div>
  )
}
