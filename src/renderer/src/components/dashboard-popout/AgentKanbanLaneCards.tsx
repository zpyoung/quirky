import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer, type Range } from '@tanstack/react-virtual'
import type { DashboardCard } from '../../../../shared/dashboard-snapshot'
import type { RepoIcon } from '../../../../shared/repo-icon'
import { extractPinnedVirtualRange } from '@/lib/pinned-virtual-range'
import { AgentKanbanCard } from './AgentKanbanCard'

const MIN_WINDOWED_CARDS = 24
const CONTROL_SELECTOR = 'button:not(:disabled), a[href], [tabindex="0"]'

type TabBridge = { paneKey: string; backwards: boolean; origin: EventTarget }

export const AgentKanbanLaneCards = memo(function AgentKanbanLaneCards({
  cards,
  scrollRef,
  repoIcons,
  now,
  dialogPaneKey,
  onOpenTerminal
}: {
  cards: DashboardCard[]
  scrollRef: React.RefObject<HTMLDivElement | null>
  repoIcons: Record<string, RepoIcon | null> | undefined
  now: number
  dialogPaneKey: string | undefined
  onOpenTerminal: (card: DashboardCard) => void
}): React.JSX.Element {
  const listRef = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [focusedPaneKey, setFocusedPaneKey] = useState<string>()
  const [pendingTab, setPendingTab] = useState<TabBridge>()
  const indexByPaneKey = useMemo(
    () => new Map(cards.map((card, index) => [card.paneKey, index])),
    [cards]
  )
  const [lastIndex, setLastIndex] = useState(indexByPaneKey)
  if (lastIndex !== indexByPaneKey) {
    setLastIndex(indexByPaneKey)
    // Leaving a lane resets disclosure, but scrolling out of its window does not.
    if ([...expanded].some((key) => !indexByPaneKey.has(key))) {
      setExpanded(new Set([...expanded].filter((key) => indexByPaneKey.has(key))))
    }
    if (focusedPaneKey && !indexByPaneKey.has(focusedPaneKey)) {
      setFocusedPaneKey(undefined)
    }
  }
  const toggleSubagents = useCallback((paneKey: string) => {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (!next.delete(paneKey)) {
        next.add(paneKey)
      }
      return next
    })
  }, [])
  const focusedIndex = focusedPaneKey === undefined ? undefined : indexByPaneKey.get(focusedPaneKey)
  const dialogIndex = dialogPaneKey === undefined ? undefined : indexByPaneKey.get(dialogPaneKey)
  const pendingIndex = pendingTab === undefined ? undefined : indexByPaneKey.get(pendingTab.paneKey)
  const windowed = cards.length >= MIN_WINDOWED_CARDS
  const virtualizer = useVirtualizer({
    enabled: windowed,
    count: cards.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => {
      const card = cards[index]
      return (
        104 +
        (card?.subagents?.length && expanded.has(card.paneKey) ? card.subagents.length * 25 : 0)
      )
    },
    getItemKey: useCallback((index: number) => cards[index]?.paneKey ?? index, [cards]),
    gap: 8,
    overscan: 6,
    rangeExtractor: useCallback(
      (range: Range) =>
        extractPinnedVirtualRange(range, [
          0,
          range.count - 1,
          focusedIndex,
          dialogIndex,
          pendingIndex
        ]),
      [focusedIndex, dialogIndex, pendingIndex]
    ),
    useFlushSync: false
  })

  useLayoutEffect(() => {
    for (const key of virtualizer.itemSizeCache.keys()) {
      if (typeof key !== 'string' || !indexByPaneKey.has(key)) {
        virtualizer.itemSizeCache.delete(key)
      }
    }
  }, [indexByPaneKey, virtualizer])

  useLayoutEffect(() => {
    if (!pendingTab) {
      return
    }
    setPendingTab(undefined)
    if (pendingIndex === undefined) {
      return
    }
    const row = listRef.current?.querySelector<HTMLElement>(
      `:scope > [data-index="${pendingIndex}"]`
    )
    if (!row || row.ownerDocument.activeElement !== pendingTab.origin) {
      return
    }
    virtualizer.scrollToIndex(pendingIndex, { align: pendingTab.backwards ? 'end' : 'start' })
    const controls = row.querySelectorAll<HTMLElement>(CONTROL_SELECTOR)
    controls.item(pendingTab.backwards ? controls.length - 1 : 0)?.focus({ preventScroll: true })
  }, [pendingIndex, pendingTab, virtualizer])

  const renderCard = (index: number, start?: number) => {
    const card = cards[index]
    return (
      <div
        key={card.paneKey}
        ref={windowed ? virtualizer.measureElement : undefined}
        role="listitem"
        aria-posinset={index + 1}
        aria-setsize={cards.length}
        data-index={index}
        className={windowed ? 'absolute inset-x-0 top-0' : undefined}
        style={start === undefined ? undefined : { transform: `translateY(${start}px)` }}
      >
        <AgentKanbanCard
          card={card}
          repoIcon={repoIcons?.[card.repoId] ?? null}
          now={now}
          subagentsOpen={expanded.has(card.paneKey)}
          onToggleSubagents={toggleSubagents}
          onOpenTerminal={onOpenTerminal}
        />
      </div>
    )
  }
  return (
    <div
      ref={listRef}
      role="list"
      className={windowed ? 'relative w-full shrink-0' : 'flex flex-col gap-2'}
      style={windowed ? { height: virtualizer.getTotalSize() } : undefined}
      onFocus={(event) => {
        const row = event.target.closest<HTMLElement>('[data-index]')
        if (row) {
          setFocusedPaneKey(cards[Number(row.dataset.index)]?.paneKey)
        }
      }}
      onKeyDown={(event) => {
        if (
          !windowed ||
          event.key !== 'Tab' ||
          event.defaultPrevented ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          !(event.target instanceof Element)
        ) {
          return
        }
        const row = event.target.closest<HTMLElement>('[data-index]')
        if (!row) {
          return
        }
        const controls = row.querySelectorAll<HTMLElement>(CONTROL_SELECTOR)
        const backwards = event.shiftKey
        if (event.target !== controls.item(backwards ? 0 : controls.length - 1)) {
          return
        }
        const nextIndex = Number(row.dataset.index) + (backwards ? -1 : 1)
        const sibling = backwards ? row.previousElementSibling : row.nextElementSibling
        const next = cards[nextIndex]
        if (next && sibling?.getAttribute('data-index') !== String(nextIndex)) {
          event.preventDefault()
          setPendingTab({ paneKey: next.paneKey, backwards, origin: event.target })
        }
      }}
    >
      {windowed
        ? virtualizer.getVirtualItems().map((item) => renderCard(item.index, item.start))
        : cards.map((_card, index) => renderCard(index))}
    </div>
  )
})
