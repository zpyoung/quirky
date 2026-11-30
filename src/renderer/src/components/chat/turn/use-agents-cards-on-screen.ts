import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'

/** How an Agents card reports itself: `track` while mounted, `setAgentIds` whenever its list changes. */
export type AgentsCardWatch = {
  track(element: Element): () => void
  setAgentIds(element: Element, agentIds: readonly string[]): void
}

const NONE: ReadonlySet<string> = new Set()
// a sliver of card at the viewport edge doesn't show the agents, so it shouldn't hide the dock
const ON_SCREEN_RATIO = 0.5

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) {
    return false
  }
  for (const id of a) {
    if (!b.has(id)) {
      return false
    }
  }
  return true
}

/**
 * The subagent ids listed on Agents cards that are inside the transcript scroller's viewport, and
 * the `watch` each card reports to. `watch` is stable, so it can sit in the turn context without
 * re-rendering the turns; only the caller re-renders when the set changes. A card counts once half
 * of it is visible. Without IntersectionObserver no card counts.
 */
export function useAgentsCardsOnScreen(scroller: RefObject<HTMLElement | null>): {
  agentIdsOnScreen: ReadonlySet<string>
  watch: AgentsCardWatch
} {
  const [agentIdsOnScreen, setAgentIdsOnScreen] = useState(NONE)
  const [cards] = useState(() => new Map<Element, readonly string[]>())
  const [visible] = useState(() => new Set<Element>())
  const observer = useRef<IntersectionObserver | null>(null)

  const publish = useCallback(() => {
    const ids = new Set<string>()
    for (const element of visible) {
      for (const id of cards.get(element) ?? []) {
        ids.add(id)
      }
    }
    setAgentIdsOnScreen((previous) => (sameIds(previous, ids) ? previous : ids))
  }, [cards, visible])

  useEffect(() => {
    const root = scroller.current
    if (!root || typeof IntersectionObserver === 'undefined') {
      return
    }
    const watcher = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= ON_SCREEN_RATIO) {
            visible.add(entry.target)
          } else {
            visible.delete(entry.target)
          }
        }
        publish()
      },
      { root, threshold: ON_SCREEN_RATIO }
    )
    observer.current = watcher
    // cards mount before this parent effect runs, so they registered while no observer existed
    for (const element of cards.keys()) {
      watcher.observe(element)
    }
    return () => {
      watcher.disconnect()
      observer.current = null
      visible.clear()
    }
  }, [scroller, cards, visible, publish])

  const watch = useMemo<AgentsCardWatch>(
    () => ({
      track(element) {
        cards.set(element, cards.get(element) ?? [])
        observer.current?.observe(element)
        return () => {
          observer.current?.unobserve(element)
          cards.delete(element)
          visible.delete(element)
          publish()
        }
      },
      setAgentIds(element, agentIds) {
        if (cards.has(element)) {
          cards.set(element, agentIds)
          publish()
        }
      }
    }),
    [cards, visible, publish]
  )

  return { agentIdsOnScreen, watch }
}
