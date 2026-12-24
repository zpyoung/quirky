import { useState } from 'react'
import { History } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { Badge } from '@/components/ui/badge'
import { useAppStore } from '@/store'
import { findStructuredAgentSessionTab } from '@/lib/structured-agent-session-tab-activation'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/runtime-client-target'
import { useStructuredConversationName } from '@/runtime/structured-conversation-name'
import { structuredChatDisplayName } from '../../../../shared/structured-chat-row-name'
import { goToNeedsYouSource } from './needs-you-navigation'
import { needsYouItemTitle, needsYouOriginPath, recentOutcomeOf } from './needs-you-presentation'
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
  const sourceEntry = { ...entry, legacyAsk: null }
  const origin = needsYouOriginPath(sourceEntry)
  const workspaceId = item.origin?.worktreeId ?? item.source.worktreeId
  const sessionId = item.source.kind === 'agent-session' ? item.source.id : null
  const alias = useAppStore((state) =>
    sessionId && workspaceId
      ? findStructuredAgentSessionTab(state.unifiedTabsByWorktree, {
          workspaceId,
          sessionId,
          target: runtimeTargetForOwnerEnvironment(entry.host.environmentId)
        })?.customLabel
      : null
  )
  const conversationName = useStructuredConversationName(entry.host.hostKey, sessionId)
  const agent = sessionId
    ? structuredChatDisplayName(alias, conversationName, origin.agent ?? '')
    : origin.agent
  const jobTitle = item.source.kind === 'pull-request' ? item.context?.trim().split('\n')[0] : null
  const outcome = recentOutcomeOf(item)
  const [unavailable, setUnavailable] = useState(false)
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
        <div
          data-needs-you-recent-origin=""
          className="text-xs text-muted-foreground [overflow-wrap:anywhere]"
        >
          {[origin.host, origin.project, origin.place, agent].filter(Boolean).join(' · ')}
        </div>
        <button
          type="button"
          onClick={() => setUnavailable(!goToNeedsYouSource(sourceEntry))}
          className="block w-full rounded-sm text-left text-sm [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {needsYouItemTitle(item)}
          {jobTitle ? (
            <span className="block text-xs text-muted-foreground">{jobTitle}</span>
          ) : null}
        </button>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <strong className="font-medium text-foreground">{outcome.headline}</strong>
          {outcome.detail === null ? null : <span>{outcome.detail}</span>}
          {outcome.chip === null ? null : (
            <Badge variant="secondary" data-needs-you-answerer="">
              {outcome.chip}
            </Badge>
          )}
        </div>
        {unavailable ? (
          <p role="status" className="mt-1 text-xs text-muted-foreground">
            {translate(
              'components.needsYou.recent.sourceUnavailable',
              'The source is no longer available here.'
            )}
          </p>
        ) : null}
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
