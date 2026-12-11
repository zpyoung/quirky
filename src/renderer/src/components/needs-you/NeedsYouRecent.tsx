import { History } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { Badge } from '@/components/ui/badge'
import { needsYouItemTitle, recentOutcomeOf } from './needs-you-presentation'
import { formatWaitTime, startOfLocalDay, useNow } from './needs-you-time'
import { endedAt, useNeedsYouRecent, type NeedsYouRecentEntry } from './use-needs-you-recent'

const DAY_MS = 24 * 60 * 60 * 1000

function dayHeading(dayStart: number, today: number): string {
  if (dayStart === today) {
    return translate('components.needsYou.recent.today', 'Today')
  }
  if (dayStart === today - DAY_MS) {
    return translate('components.needsYou.recent.yesterday', 'Yesterday')
  }
  return new Date(dayStart).toLocaleDateString([], {
    weekday: 'long',
    month: 'short',
    day: 'numeric'
  })
}

function whenText(at: number, now: number, sameDay: boolean): string {
  return sameDay
    ? formatWaitTime(now - at)
    : new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function RecentRow({
  entry,
  now,
  sameDay
}: {
  entry: NeedsYouRecentEntry
  now: number
  sameDay: boolean
}): React.JSX.Element {
  const { item } = entry
  const outcome = recentOutcomeOf(item, entry.ruleLabel)
  return (
    <div
      role="listitem"
      data-needs-you-recent-row=""
      className="grid grid-cols-[44px_1fr] gap-x-2.5 border-t border-border py-2 pr-3 pl-2 first:border-t-0"
    >
      <div className="text-right font-mono text-2xs leading-relaxed font-medium text-muted-foreground">
        {whenText(endedAt(item), now, sameDay)}
      </div>
      <div className="min-w-0">
        <div className="text-sm [overflow-wrap:anywhere]">{needsYouItemTitle(item)}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <strong className="font-medium text-foreground">{outcome.headline}</strong>
          {outcome.detail === null ? null : <span>{outcome.detail}</span>}
          {outcome.chip === null ? null : (
            <Badge
              variant="secondary"
              data-needs-you-answerer=""
              className="h-auto min-w-0 max-w-full whitespace-normal [overflow-wrap:anywhere]"
              title={entry.ruleLabel ?? undefined}
            >
              {outcome.chip}
            </Badge>
          )}
        </div>
      </div>
    </div>
  )
}

/** The last 7 days of answered, settled, withdrawn and cleared items, grouped by day. */
export function NeedsYouRecent(): React.JSX.Element {
  const { entries, loaded } = useNeedsYouRecent()
  const now = useNow(60_000)
  if (entries.length === 0) {
    return (
      <div
        data-needs-you-recent-empty=""
        className="flex flex-col items-center gap-1.5 px-6 py-14 text-center text-xs text-muted-foreground"
      >
        <History aria-hidden="true" className="mb-1.5 size-7 opacity-60" strokeWidth={1.6} />
        <b className="text-sm font-semibold text-foreground">
          {loaded
            ? translate('components.needsYou.recent.emptyTitle', 'Nothing in the last 7 days')
            : translate('components.needsYou.recent.loading', 'Loading…')}
        </b>
        {loaded ? (
          <span>
            {translate(
              'components.needsYou.recent.emptyDetail',
              'Answered and cleared items show here with the answer and who gave it.'
            )}
          </span>
        ) : null}
      </div>
    )
  }
  const today = startOfLocalDay(now)
  const groups = new Map<number, NeedsYouRecentEntry[]>()
  for (const entry of entries) {
    const day = startOfLocalDay(endedAt(entry.item))
    groups.set(day, [...(groups.get(day) ?? []), entry])
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
      {[...groups].map(([day, rows]) => (
        <section key={day} aria-label={dayHeading(day, today)}>
          <h5 className="px-3 pt-3 pb-1 pl-15.5 text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
            {dayHeading(day, today)}
          </h5>
          <div role="list">
            {rows.map((entry) => (
              <RecentRow key={entry.key} entry={entry} now={now} sameDay={day === today} />
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
