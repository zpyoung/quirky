import { useId, useMemo, useState } from 'react'
import { AlertCircle, Bot, ChevronUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/structured-agent-session-subagent-roster'
import { SubagentRow } from '../cards/SubagentRow'
import { dockSummary, type DockRow } from './agent-dock-summary'

const EMPTY_IDS: ReadonlySet<string> = new Set()
const EMPTY_ORDER: ReadonlyMap<string, number> = new Map()

export function AgentDock({
  roster,
  agentIdsOnScreen = EMPTY_IDS
}: {
  roster: StructuredAgentSubagentRoster
  agentIdsOnScreen?: ReadonlySet<string>
}) {
  const listId = useId()
  const [order, setOrder] = useState<ReadonlyMap<string, number> | null>(null)
  const [dismissed, setDismissed] = useState(EMPTY_IDS)
  const summary = useMemo(
    () => dockSummary(roster, agentIdsOnScreen, dismissed),
    [roster, agentIdsOnScreen, dismissed]
  )
  const expanded = order !== null
  if (!summary || (!summary.visible && !expanded)) {
    if (expanded) {
      setOrder(null)
    }
    return null
  }
  const { rows, subagentCount, failures, unavailable } = summary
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
    subagentText,
    failed,
    unavailable > 0
      ? translate('components.chat.subagents.unavailableCount', '{{count}} not reporting', {
          count: unavailable
        })
      : null
  ]
    .filter(Boolean)
    .join(' · ')
  const Icon = failed ? AlertCircle : Bot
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
            <Icon aria-hidden className={cn('shrink-0', failed && 'text-destructive')} />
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
            {displayRows.map((row: DockRow) => (
              <SubagentRow key={row.key} entry={row.entry} />
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
