import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Activity,
  Bot,
  ChevronDown,
  CircleAlert,
  CircleHelp,
  Loader2,
  SquareTerminal,
  Workflow
} from 'lucide-react'
import type { AgentSessionBackgroundTask } from '../../../../../shared/agent-session-wire'
import type {
  AgentChildRowContext,
  AgentChildRowModel
} from '../../../../../shared/agent-child-row-model'
import type { AgentChildWorkView } from '../../../../../shared/agent-status-child-work-view'
import { AgentChildRowContent } from '@/components/AgentChildRowContent'
import { agentChildRowName } from '@/components/agent-child-row-text'
import { Button } from '@/components/ui/button'
import { useNow } from '@/hooks/use-now'
import { translate } from '@/i18n/i18n'
import {
  NATIVE_CHAT_TASK_COPY,
  type NativeChatTaskRow,
  type NativeChatTaskStrip
} from '../../../../../shared/native-chat-task-roster'
import {
  backgroundTasksHeaderText,
  NARROW_BACKGROUND_TASKS_STRIP_REM
} from '../../../../../shared/background-task-header-content'
import {
  backgroundTaskRowMeta,
  backgroundTaskRowStopId,
  backgroundTasksStripTicks,
  buildBackgroundTaskGroupsFromViews,
  type BackgroundTaskGroup
} from '../../../../../shared/background-task-roster'
import { backgroundTasksHeaderContent } from '@/components/native-chat/background-task-header-content'
import {
  backgroundTaskGroupLabel,
  buildBackgroundTaskGroups
} from '@/components/native-chat/background-task-roster'
import { sayBackgroundTaskTranslated as say } from '@/components/native-chat/background-task-words-text'
import type { ChatTaskReveal } from '../chat-task-roster'

/** Border-box width at the live root font size; no viewport media query, so a
 *  narrow split pane on a wide monitor behaves like a narrow window. */
const NARROW_STRIP_REM = NARROW_BACKGROUND_TASKS_STRIP_REM

function rootFontSizePx(): number {
  const parsed = Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 16
}

/** Observe the strip's own border-box width; the viewport is only the
 *  pre-measurement stand-in before the first observer callback. */
function useNarrowStrip(ref: React.RefObject<HTMLDivElement | null>): boolean {
  const [narrow, setNarrow] = useState(() => window.innerWidth < NARROW_STRIP_REM * 16)
  useEffect(() => {
    const element = ref.current
    if (!element || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver((observerEntries) => {
      const width =
        observerEntries[0]?.borderBoxSize?.[0]?.inlineSize ?? element.getBoundingClientRect().width
      setNarrow(width < NARROW_STRIP_REM * rootFontSizePx())
    })
    observer.observe(element, { box: 'border-box' })
    return () => observer.disconnect()
  }, [ref])
  return narrow
}

/** Shared with the transcript row so a task reads as the same thing in the
 *  strip above the composer and in the row that outlives it. */
export const KIND_ICONS = {
  agent: Bot,
  command: SquareTerminal,
  monitor: Activity,
  workflow: Workflow,
  unknown: CircleHelp
} as const

/** Monitoring is a STATE the app colours the same on every surface — the agent
 *  sidebar and `AgentStateDot` both draw an amber heartbeat — so the strip must
 *  match it or the two stop reading as the same thing. The other four are plain
 *  kind markers and stay neutral. `dimmed` is the running-turn treatment. */
function kindIconTone(kind: AgentSessionBackgroundTask['kind'], dimmed: boolean): string {
  const tone = kind === 'monitor' ? 'text-yellow-500' : 'text-muted-foreground'
  return dimmed ? `${tone}/40` : tone
}

/** Scrolls the open list to a background task's row, by the provider id the task roster names it
 *  by, and focuses it. False when the list does not hold it. */
function focusBackgroundTaskRow(list: HTMLElement, taskId: string): boolean {
  const row = [...list.querySelectorAll<HTMLElement>('[data-background-task-id]')].find(
    (element) => element.dataset.backgroundTaskId === taskId
  )
  if (!row) {
    return false
  }
  row.scrollIntoView({ block: 'nearest' })
  row.focus({ preventScroll: true })
  return true
}

function BackgroundTaskRow(props: {
  row: AgentChildRowModel
  now: number
  supportsTaskStop: boolean
  stoppingTaskIds: ReadonlySet<string>
  onStop: (taskId: string) => void
}): React.JSX.Element {
  const { row, now } = props
  const Icon = KIND_ICONS[row.kind]
  const meta = backgroundTaskRowMeta(row, now)
  const stopId = backgroundTaskRowStopId(row, props.supportsTaskStop)
  return (
    <>
      <li
        data-background-task-id={row.providerId ?? row.id}
        tabIndex={-1}
        className="flex h-6 min-w-0 items-center gap-2 rounded-md text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Icon aria-hidden="true" className={`size-3.5 shrink-0 ${kindIconTone(row.kind, false)}`} />
        {/* Every attention state states its reason on the row; `unverifiable` is never dropped. */}
        <AgentChildRowContent
          row={row}
          now={now}
          leadClassName="font-medium text-foreground"
          trailClassName="text-muted-foreground"
          separator=" · "
          dotTitle={null}
        />
        {meta ? (
          <span className="shrink-0 font-mono text-3xs tabular-nums text-muted-foreground">
            {meta}
          </span>
        ) : null}
        {stopId !== null ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label={say('stopTask', { value0: agentChildRowName(row) })}
            disabled={props.stoppingTaskIds.has(stopId)}
            onClick={() => props.onStop(stopId)}
          >
            {say('stop')}
          </Button>
        ) : null}
      </li>
      {row.owned.length > 0 ? (
        // Work a child owns (its shell, a nested agent) reads beneath it, not in its kind's group.
        <li>
          <ul role="list" className="ml-5 space-y-0.5">
            {row.owned.map((owned) => (
              <BackgroundTaskRow
                key={owned.id}
                row={owned}
                now={now}
                supportsTaskStop={props.supportsTaskStop}
                stoppingTaskIds={props.stoppingTaskIds}
                onStop={props.onStop}
              />
            ))}
          </ul>
        </li>
      ) : null}
    </>
  )
}

/** The roster's running count and the subset waiting on the owner, which a waiting task joins
 *  once each. */
function RosterHeader({ strip }: { strip: NativeChatTaskStrip }): React.JSX.Element {
  const names = strip.runningTasks.map((task) => task.label).filter(Boolean)
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <Loader2
        aria-hidden="true"
        className="size-3 shrink-0 animate-spin text-agent-working motion-reduce:animate-none"
      />
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium text-foreground">{rosterRunningWords(strip)}</span>
        {names.length > 0 ? <span>{` · ${names.join(', ')}`}</span> : null}
      </span>
      {strip.needsYou > 0 ? (
        <span className="flex shrink-0 items-center gap-1 text-agent-question-text">
          <CircleAlert aria-hidden="true" className="size-3 text-agent-question" />
          {rosterNeedsYouWords(strip)}
        </span>
      ) : null}
    </span>
  )
}

function rosterRunningWords(strip: NativeChatTaskStrip): string {
  return strip.running === 1
    ? translate('components.chat.tasks.runningOne', NATIVE_CHAT_TASK_COPY.stripRunningOne)
    : translate('components.chat.tasks.running', NATIVE_CHAT_TASK_COPY.stripRunning, {
        count: strip.running
      })
}

function rosterNeedsYouWords(strip: NativeChatTaskStrip): string {
  return translate('components.chat.tasks.needsYou', NATIVE_CHAT_TASK_COPY.needsYou, {
    count: strip.needsYou
  })
}

/** A running subagent in the open strip; selecting it opens its pending prompt or its detail. */
function RosterAgentRow({
  task,
  onSelect
}: {
  task: NativeChatTaskRow
  onSelect: (task: NativeChatTaskRow, opener: HTMLElement) => void
}): React.JSX.Element {
  const needsYou = task.state === 'needs-you'
  return (
    <li>
      <button
        type="button"
        data-task-state={task.state}
        className="flex h-6 w-full min-w-0 items-center gap-2 rounded-md text-left text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={(event) => onSelect(task, event.currentTarget)}
      >
        {needsYou ? (
          <CircleAlert aria-hidden="true" className="size-3.5 shrink-0 text-agent-question" />
        ) : (
          <Bot aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1 truncate font-medium">{task.label}</span>
        <span className={needsYou ? 'shrink-0 text-agent-question-text' : 'shrink-0'}>
          {translate(
            `components.chat.cards.taskState.${task.state}`,
            NATIVE_CHAT_TASK_COPY.state[task.state]
          )}
        </span>
      </button>
    </li>
  )
}

export function BackgroundTasksStrip(props: {
  /** The chat's task roster across turns: the header counts its running tasks and those waiting
   *  on the owner, and the open strip lists its running subagents. */
  roster?: {
    strip: NativeChatTaskStrip
    onSelect: (task: NativeChatTaskRow, opener: HTMLElement) => void
  }
  tasks: readonly AgentSessionBackgroundTask[]
  settledTasks: readonly AgentSessionBackgroundTask[]
  /** The host's child views, when it publishes them; rows then read these instead of the tasks. */
  childViews?: readonly AgentChildWorkView[]
  /** The session's parent-row context for those views, the one its sidebar rows read; without
   *  it every live claim stands as reported. */
  childRowContext?: AgentChildRowContext
  supportsTaskStop: boolean
  /** The shared view's rule for the untargeted Stop; hidden when the provider exposes no honest
   *  stop at all, rather than offering a button that cannot act. */
  offersStopAll: boolean
  /** Some running work is not listed, so the rows are not the whole roster. */
  incomplete?: boolean
  stoppingTaskIds: ReadonlySet<string>
  stoppingAll: boolean
  /** True while the session is idle: only then may the strip speak as the
   *  animated monitoring indicator. A running turn owns the voice. */
  indicatorActive: boolean
  isVisible: boolean
  /** Owned by the parent. The strip is mounted on live work, so it disappears
   *  and comes back whenever the roster momentarily empties between two pieces
   *  of a sequential fan-out — settled rows are flushed at that same instant
   *  and hold nothing open — and local state would collapse the list on every
   *  such gap. */
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
  onStop: (taskId?: string) => void
  /** The background task the reader selected on its card: the open list focuses its row once. */
  revealed?: ChatTaskReveal | null
}): React.JSX.Element {
  const expanded = props.expanded
  const taskListId = useId()
  const stripRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const focusedReveal = useRef<ChatTaskReveal | null>(null)
  const revealed = props.revealed ?? null
  useEffect(() => {
    const list = listRef.current
    if (revealed && revealed !== focusedReveal.current && expanded && list) {
      focusedReveal.current = revealed
      focusBackgroundTaskRow(list, revealed.taskId)
    }
  }, [revealed, expanded])
  const narrow = useNarrowStrip(stripRef)
  // The 1 Hz elapsed tick must not re-group, re-sort and re-translate the whole roster.
  const groups: BackgroundTaskGroup[] = useMemo(
    () =>
      props.childViews !== undefined
        ? buildBackgroundTaskGroupsFromViews(props.childViews, props.childRowContext)
        : buildBackgroundTaskGroups(props.tasks, props.settledTasks),
    [props.childViews, props.childRowContext, props.tasks, props.settledTasks]
  )
  const now = useNow(1_000, props.isVisible && backgroundTasksStripTicks(groups, expanded))
  const header = backgroundTasksHeaderContent(groups, { narrow, now })
  const roster = props.roster
  const headerText = roster
    ? [
        rosterRunningWords(roster.strip),
        ...(roster.strip.needsYou > 0 ? [rosterNeedsYouWords(roster.strip)] : [])
      ].join(', ')
    : backgroundTasksHeaderText(header)
  const rosterAgents = roster
    ? roster.strip.runningTasks.filter((task) => task.kind === 'agent')
    : []
  return (
    <div
      data-native-chat-background-tasks="true"
      className="group/tasks shrink-0 bg-chat-canvas px-3 pt-2 sm:px-4"
    >
      <div className="mx-auto w-full max-w-(--chat-content-max-width)">
        <div
          ref={stripRef}
          className="overflow-hidden rounded-lg border border-border bg-muted/50 text-xs text-muted-foreground shadow-xs"
        >
          <div className="flex h-8 items-center px-1.5">
            <button
              type="button"
              className="flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1.5 text-left outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring"
              aria-expanded={expanded}
              aria-controls={taskListId}
              aria-label={headerText}
              onClick={() => props.onExpandedChange(!expanded)}
            >
              {roster ? (
                <RosterHeader strip={roster.strip} />
              ) : (
                <span className="min-w-0 truncate">
                  {header.segments.map((segment, index) => {
                    // A collapsed total spans kinds, so no single icon can stand for it.
                    const kind = segment.kind
                    const Icon = kind ? KIND_ICONS[kind] : null
                    return (
                      <span key={segment.kind ?? 'total'}>
                        {/* A text token, not `--border`: that one is a divider line
                        (7% white in dark) and reads as invisible at this size. */}
                        {index > 0 ? <span className="text-muted-foreground"> · </span> : null}
                        {Icon && kind ? (
                          <Icon
                            aria-hidden="true"
                            // The turn owns the voice: same icons, dimmed until it ends.
                            className={`mr-1 inline size-3 align-[-0.125em] ${kindIconTone(
                              kind,
                              !props.indicatorActive
                            )}`}
                          />
                        ) : null}
                        <span className="font-medium text-foreground">{segment.text}</span>
                      </span>
                    )
                  })}
                  {header.detail ? (
                    <span>
                      {header.segments.length > 0 ? ' — ' : null}
                      {header.detail}
                    </span>
                  ) : null}
                </span>
              )}
              <ChevronDown
                aria-hidden="true"
                className={`size-3 transition-transform motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`}
              />
            </button>
          </div>
          {expanded ? (
            <div
              ref={listRef}
              id={taskListId}
              className="scrollbar-sleek max-h-40 overflow-y-auto border-t border-border px-3 py-2"
            >
              {roster && rosterAgents.length > 0 ? (
                <div className={groups.length > 0 ? 'mb-1.5 border-b border-border/60 pb-1.5' : ''}>
                  <p className="px-0.5 pb-1 font-mono text-3xs uppercase tracking-wider text-muted-foreground">
                    {backgroundTaskGroupLabel('agent')}
                  </p>
                  <ul
                    role="list"
                    aria-label={backgroundTaskGroupLabel('agent')}
                    className="space-y-0.5"
                  >
                    {rosterAgents.map((task) => (
                      <RosterAgentRow key={task.id} task={task} onSelect={roster.onSelect} />
                    ))}
                  </ul>
                </div>
              ) : null}
              {groups.length > 0 ? (
                groups.map((group, index) => (
                  <div
                    key={group.kind}
                    className={index > 0 ? 'mt-1.5 border-t border-border/60 pt-1.5' : ''}
                  >
                    <p className="px-0.5 pb-1 font-mono text-3xs uppercase tracking-wider text-muted-foreground">
                      {backgroundTaskGroupLabel(group.kind)}
                    </p>
                    <ul
                      role="list"
                      aria-label={backgroundTaskGroupLabel(group.kind)}
                      className="space-y-0.5"
                    >
                      {group.tasks.map((entry) => (
                        <BackgroundTaskRow
                          key={entry.row.id}
                          row={entry.row}
                          now={now}
                          supportsTaskStop={props.supportsTaskStop}
                          stoppingTaskIds={props.stoppingTaskIds}
                          onStop={props.onStop}
                        />
                      ))}
                    </ul>
                  </div>
                ))
              ) : rosterAgents.length > 0 ? null : (
                <p>{say('detailsUnavailable')}</p>
              )}
              {props.incomplete && groups.length > 0 ? (
                <p className="mt-1.5">{say('detailsUnavailable')}</p>
              ) : null}
              {props.offersStopAll ? (
                <div className={groups.length > 0 ? 'mt-2 border-t border-border pt-2' : 'mt-2'}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-label={say('stopAll')}
                    disabled={props.stoppingAll}
                    onClick={() => props.onStop()}
                  >
                    {say('stop')}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}
