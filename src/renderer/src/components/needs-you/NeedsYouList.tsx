import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/lib/ipc-error'
import type { NeedsYouEntry } from '@/store/slices/needs-you/needs-you-view'
import { NeedsYouEmptyState } from './NeedsYouEmptyState'
import { NeedsYouFloorDetail } from './NeedsYouFloorDetail'
import { NeedsYouHostBanners } from './NeedsYouHostBanners'
import { NeedsYouRow } from './NeedsYouRow'
import { NeedsYouUpdateRow } from './NeedsYouUpdateRow'
import { clearNeedsYouUpdates } from './needs-you-client'
import type { RowOutcome } from './needs-you-outcome'
import { isFloorItem } from './needs-you-presentation'
import { useNow } from './needs-you-time'
import { useNeedsYouView } from './use-needs-you-view'

const OUTCOME_VISIBLE_MS = 4_000

type RetainedRow = { entry: NeedsYouEntry; held: boolean; outcome: RowOutcome }

/**
 * Keeps a row on screen with what happened to it after your answer, even once the host has
 * dropped the item, so the confirmation or "answered elsewhere" is readable before it leaves.
 */
function useRetainedOutcomes(): {
  retained: Readonly<Record<string, RetainedRow>>
  record: (entry: NeedsYouEntry, held: boolean, outcome: RowOutcome) => void
} {
  const [retained, setRetained] = useState<Readonly<Record<string, RetainedRow>>>({})
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const record = useCallback((entry: NeedsYouEntry, held: boolean, outcome: RowOutcome) => {
    setRetained((current) => ({ ...current, [entry.key]: { entry, held, outcome } }))
    const previous = timers.current.get(entry.key)
    if (previous !== undefined) {
      clearTimeout(previous)
    }
    timers.current.set(
      entry.key,
      setTimeout(() => {
        timers.current.delete(entry.key)
        setRetained(({ [entry.key]: _gone, ...rest }) => rest)
      }, OUTCOME_VISIBLE_MS)
    )
  }, [])
  useEffect(() => {
    const pending = timers.current
    return () => {
      pending.forEach((timer) => clearTimeout(timer))
      pending.clear()
    }
  }, [])
  return { retained, record }
}

/** The live rows, plus any answered row the host has already dropped, oldest wait first. */
function withRetained(
  live: readonly NeedsYouEntry[],
  retained: Readonly<Record<string, RetainedRow>>,
  held: boolean
): NeedsYouEntry[] {
  const liveKeys = new Set(live.map((entry) => entry.key))
  const gone = Object.values(retained)
    .filter((row) => row.held === held && !liveKeys.has(row.entry.key))
    .map((row) => row.entry)
  return [...live, ...gone].sort((a, b) => a.item.waitStartAt - b.item.waitStartAt)
}

function SectionHeader({
  title,
  count,
  note,
  action
}: {
  title: string
  count: number
  note?: string
  action?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex items-baseline justify-between px-3 pt-3 pb-1.5">
      <h5 className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
        {title}
        <em className="ml-1 font-semibold text-foreground not-italic">{count}</em>
      </h5>
      {action ??
        (note === undefined ? null : (
          <small className="text-2xs text-muted-foreground">{note}</small>
        ))}
    </div>
  )
}

/**
 * What is waiting on you, from every host: blocking items oldest first with their wait time and
 * origin, the ones the avatar is looking at, and updates. The panel and the avatar pane both
 * draw this one component from the same data, so they cannot disagree.
 */
export function NeedsYouList({ onOpenRecent }: { onOpenRecent?: () => void }): React.JSX.Element {
  const view = useNeedsYouView()
  const now = useNow()
  const { retained, record } = useRetainedOutcomes()
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  const [reviewKey, setReviewKey] = useState<string | null>(null)

  const waiting = withRetained(view.waiting, retained, false)
  const held = withRetained(view.held, retained, true)
  const reviewing = [...waiting, ...held].find((entry) => entry.key === reviewKey)
  const toggle = (key: string): void => setExpandedKey((current) => (current === key ? null : key))
  const clearAll = (): void => {
    const hosts = new Map(view.updates.map((entry) => [entry.host.hostKey, entry.host]))
    void Promise.all(
      [...hosts.values()].map((host) => clearNeedsYouUpdates(host, { all: true }))
    ).catch((caught: unknown) =>
      toast.error(
        readIpcErrorDetail(caught) ??
          translate('components.needsYou.clearFailed', "Couldn't clear that update.")
      )
    )
  }

  if (reviewing !== undefined) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
        <NeedsYouFloorDetail
          entry={reviewing}
          onBack={() => setReviewKey(null)}
          onOutcome={(outcome) => record(reviewing, view.held.includes(reviewing), outcome)}
        />
      </div>
    )
  }

  const empty = waiting.length === 0 && held.length === 0 && view.updates.length === 0
  const renderRows = (entries: readonly NeedsYouEntry[], isHeld: boolean): React.JSX.Element => (
    <div role="list">
      {entries.map((entry) => (
        <NeedsYouRow
          key={entry.key}
          entry={entry}
          now={now}
          held={isHeld}
          outcome={retained[entry.key]?.outcome ?? null}
          expanded={expandedKey === entry.key}
          onToggleExpanded={() => toggle(entry.key)}
          onOutcome={(outcome) => record(entry, isHeld, outcome)}
          onReview={() => setReviewKey(isFloorItem(entry.item) ? entry.key : null)}
        />
      ))}
    </div>
  )

  return (
    <div data-needs-you-list="" className="flex min-h-0 flex-1 flex-col">
      <NeedsYouHostBanners banners={view.banners} now={now} />
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
        {empty ? (
          <NeedsYouEmptyState now={now} onOpenRecent={onOpenRecent} />
        ) : (
          <>
            {waiting.length > 0 ? (
              <section aria-label={translate('components.needsYou.waiting', 'Waiting on you')}>
                <SectionHeader
                  title={translate('components.needsYou.waiting', 'Waiting on you')}
                  count={view.count}
                  note={translate('components.needsYou.oldestFirst', 'oldest first')}
                />
                {renderRows(waiting, false)}
              </section>
            ) : null}
            {held.length > 0 ? (
              <section
                aria-label={translate('components.needsYou.held.title', 'Avatar is looking at')}
              >
                <SectionHeader
                  title={translate('components.needsYou.held.title', 'Avatar is looking at')}
                  count={held.length}
                  note={translate('components.needsYou.held.note', 'not counted yet')}
                />
                {renderRows(held, true)}
              </section>
            ) : null}
            {view.updates.length > 0 ? (
              <section aria-label={translate('components.needsYou.updates', 'Updates')}>
                <SectionHeader
                  title={translate('components.needsYou.updates', 'Updates')}
                  count={view.updates.length}
                  action={
                    <Button type="button" size="xs" variant="ghost" onClick={clearAll}>
                      {translate('components.needsYou.clearAll', 'Clear all')}
                    </Button>
                  }
                />
                <div role="list">
                  {view.updates.map((entry) => (
                    <NeedsYouUpdateRow
                      key={entry.key}
                      entry={entry}
                      now={now}
                      expanded={expandedKey === entry.key}
                      onToggleExpanded={() => toggle(entry.key)}
                    />
                  ))}
                </div>
              </section>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}
