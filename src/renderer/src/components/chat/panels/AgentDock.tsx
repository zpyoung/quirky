import { useId, useMemo, useState } from 'react'
import { AlertCircle, Bot, ChevronUp, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import type { WorkstreamMemberSession } from '@/fork-workstreams/workstream-selectors'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/structured-agent-session-subagent-roster'
import { formatAgentTypeLabel } from '../../../../../shared/agent-type-label'
import { openWorkstreamSession } from '../../fork-workstreams/workstream-session-navigation'
import { SubagentRow } from '../cards/SubagentRow'
import { dockSummary, type DockRow } from './agent-dock-summary'

const NO_WORKERS: readonly WorkstreamMemberSession[] = []
const EMPTY_IDS: ReadonlySet<string> = new Set()
const EMPTY_ORDER: ReadonlyMap<string, number> = new Map()

function WorkerRow({ worker }: { worker: WorkstreamMemberSession }) {
  const state =
    worker.phase === 'needs-you'
      ? translate('components.chat.subagents.workerWaiting', 'Needs you')
      : worker.phase === 'done'
        ? translate('components.chat.cards.agentStateCompleted', 'completed')
        : worker.phase === 'working'
          ? translate('components.chat.cards.agentStateWorking', 'working')
          : translate('components.chat.cards.agentStateIdle', 'idle')
  return (
    <li>
      <button
        type="button"
        onClick={() => openWorkstreamSession(worker)}
        className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <Users className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-medium" title={worker.label}>
          {worker.label}
        </span>
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          {formatAgentTypeLabel(worker.agent)}
        </span>
        <span
          className={cn(
            'shrink-0 text-xs text-muted-foreground',
            worker.phase === 'needs-you' && 'text-chat-warning'
          )}
        >
          {state}
        </span>
      </button>
    </li>
  )
}

export function AgentDock({
  roster,
  agentIdsOnScreen = EMPTY_IDS,
  agentIdsInStrip = EMPTY_IDS,
  workers = NO_WORKERS
}: {
  roster: StructuredAgentSubagentRoster
  agentIdsOnScreen?: ReadonlySet<string>
  /** Running subagents the tasks strip above lists, which the dock leaves to it. */
  agentIdsInStrip?: ReadonlySet<string>
  workers?: readonly WorkstreamMemberSession[]
}) {
  const listId = useId()
  const [order, setOrder] = useState<ReadonlyMap<string, number> | null>(null)
  const [dismissed, setDismissed] = useState(EMPTY_IDS)
  const summary = useMemo(
    () => dockSummary(roster, workers, agentIdsOnScreen, dismissed, agentIdsInStrip),
    [roster, workers, agentIdsOnScreen, dismissed, agentIdsInStrip]
  )
  const expanded = order !== null
  if (!summary || (!summary.visible && !expanded)) {
    if (expanded) {
      setOrder(null)
    }
    return null
  }
  const { rows, workerCount, subagentCount, attention, failures, unavailable } = summary
  const workerText =
    workerCount === 1
      ? translate('components.chat.subagents.oneWorker', '1 worker')
      : workerCount > 1
        ? translate('components.chat.subagents.workerCount', '{{count}} workers', {
            count: workerCount
          })
        : null
  const subagentText =
    subagentCount === 1
      ? translate('components.chat.subagents.oneSubagent', '1 subagent')
      : subagentCount > 1
        ? translate('components.chat.subagents.subagentCount', '{{count}} subagents', {
            count: subagentCount
          })
        : null
  const failed =
    failures.length > 0
      ? translate('components.chat.subagents.failedCount', '{{count}} failed', {
          count: failures.length
        })
      : null
  const label = [
    workerText,
    subagentText,
    attention === 1
      ? translate('components.chat.subagents.attentionOne', '1 needs you')
      : attention > 1
        ? translate('components.chat.subagents.attentionCount', '{{count}} need you', {
            count: attention
          })
        : null,
    failed,
    unavailable > 0
      ? translate('components.chat.subagents.unavailableCount', '{{count}} not reporting', {
          count: unavailable
        })
      : null
  ]
    .filter(Boolean)
    .join(' · ')
  const Icon = attention || failed ? AlertCircle : workerCount ? Users : Bot
  const held = order ?? EMPTY_ORDER
  const displayRows = expanded
    ? rows.slice().sort((a, b) => (held.get(a.key) ?? held.size) - (held.get(b.key) ?? held.size))
    : []
  return (
    <div className="shrink-0 bg-chat-canvas px-3 pt-2 sm:px-4">
      <section
        className={cn(
          'mx-auto max-w-(--chat-content-max-width)',
          expanded && 'rounded-lg border border-border bg-card text-card-foreground'
        )}
        aria-label={translate('components.chat.subagents.dock', 'Workers and subagents')}
        data-agent-dock=""
      >
        <div className={cn('flex min-w-0 items-center gap-1', expanded && 'p-1')}>
          <Button
            type="button"
            variant={expanded ? 'ghost' : 'outline'}
            size="xs"
            className={cn(
              'h-auto min-h-6 min-w-0 justify-start py-1 text-left whitespace-normal',
              expanded && 'flex-1'
            )}
            aria-expanded={expanded}
            aria-controls={expanded ? listId : undefined}
            onClick={() =>
              setOrder(expanded ? null : new Map(rows.map((row, index) => [row.key, index])))
            }
          >
            <Icon
              aria-hidden
              className={cn(
                'shrink-0',
                attention > 0 && 'text-chat-warning',
                attention === 0 && failed && 'text-destructive'
              )}
            />
            {label}
            <ChevronUp
              aria-hidden
              className={cn('ml-auto shrink-0 text-muted-foreground', expanded && 'rotate-180')}
            />
          </Button>
          {expanded && failed && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="shrink-0 text-muted-foreground"
              onClick={() => setDismissed(new Set([...dismissed, ...failures]))}
            >
              {translate('components.chat.subagents.clearFailures', 'Clear failures')}
            </Button>
          )}
        </div>
        {expanded && (
          <ul
            id={listId}
            className="max-h-36 overflow-auto overscroll-contain border-t border-border p-1 scrollbar-sleek"
          >
            {displayRows.map((row: DockRow) =>
              row.kind === 'worker' ? (
                <WorkerRow key={row.key} worker={row.worker} />
              ) : (
                <SubagentRow key={row.key} entry={row.entry} />
              )
            )}
          </ul>
        )}
      </section>
    </div>
  )
}
