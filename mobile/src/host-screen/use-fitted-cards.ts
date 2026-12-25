import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useWindowDimensions, type LayoutChangeEvent } from 'react-native'
import type { WorktreeCardDetails } from '../../../src/shared/worktree/card-properties'
import { DEFAULT_TITLE_LINE_HEIGHT, fitPhoneCards } from '../worktree/auto-card-layout-fit'
import { createCardFitSchedule } from '../worktree/card-fit-schedule'
import type { Section } from '../worktree/workspace-list-types'
import type { MobileViewState } from '../worktree/workspace-view-settings'
import { getWorktreeRowIdentity } from '../worktree/worktree-host-row-identity'

const NO_EXPANDED_CARDS: ReadonlySet<string> = new Set()

function sameKeys(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...left].every((key) => right.has(key))
}

/** Rows and headers whose arrival or removal changes the fit; a reorder alone does not. */
function listMembership(sections: readonly Section[]): string {
  return sections
    .flatMap((section) => [
      section.key,
      ...section.data.map((row) => `${section.key} ${getWorktreeRowIdentity(row)}`),
      ...(section.pendingCreations ?? []).map((creation) => `${section.key} ${creation.key}`)
    ])
    .sort()
    .join('\n')
}

type FittedCardsArgs = {
  enabled: boolean
  sections: readonly Section[]
  view: MobileViewState
  /** What an expanded card shows. */
  details: WorktreeCardDetails
  /** The search bar and its keyboard shorten the list; the cards keep the fit they had. */
  searching: boolean
  /** The room kept under the last row. */
  reservedHeight: number
}

/**
 * Which cards the phone's Auto layout shows expanded, as row identities; null while Auto is off.
 * The fit runs again when the list, the view, the window or the text size changes. An agent's
 * activity, a new selection or a banner never moves a card.
 */
export function useFittedCards(args: FittedCardsArgs) {
  const { enabled, sections, view, searching } = args
  const { width, height } = useWindowDimensions()
  const [expanded, setExpanded] = useState(NO_EXPANDED_CARDS)
  const [titleLineHeight, setTitleLineHeight] = useState(DEFAULT_TITLE_LINE_HEIGHT)
  const latest = useRef({ ...args, titleLineHeight, expanded })
  const list = useRef({ width, height, restingHeight: 0, windowMoved: false })
  // Recorded with Auto off too, so turning it on fits real heights at once.
  const measured = useRef({
    compact: new Map<string, number>(),
    expanded: new Map<string, number>(),
    headers: new Map<string, number>(),
    shownExpanded: new Map<string, boolean>()
  })

  const fit = useCallback((): boolean => {
    const current = latest.current
    if (!current.enabled || list.current.restingHeight === 0) {
      return false
    }
    const next = fitPhoneCards({
      sections: current.sections,
      details: current.details,
      agentActivityDisplayMode: current.view.agentActivityDisplayMode,
      titleLineHeight: current.titleLineHeight,
      measured: measured.current,
      viewportHeight: list.current.restingHeight - current.reservedHeight
    })
    if (sameKeys(current.expanded, next)) {
      return false
    }
    latest.current = { ...current, expanded: next }
    setExpanded(next)
    return true
  }, [])
  const [schedule] = useState(() => createCardFitSchedule(fit))

  const membership = useMemo(() => listMembership(sections), [sections])
  const cardLook = JSON.stringify([
    view.worktreeCardProperties,
    view.agentActivityDisplayMode,
    titleLineHeight
  ])
  const viewScope = JSON.stringify([view.activeViewId, view.groupBy, view.sortBy, view.filters])

  useLayoutEffect(() => {
    latest.current = { ...args, titleLineHeight, expanded: latest.current.expanded }
  })

  useLayoutEffect(() => {
    // The layout on screen reports its new height; the other one's is from before the change.
    const heights = measured.current
    for (const [key, shownExpanded] of heights.shownExpanded) {
      ;(shownExpanded ? heights.compact : heights.expanded).delete(key)
    }
  }, [cardLook])

  useLayoutEffect(() => {
    if (enabled) {
      schedule.begin()
    }
    return schedule.stop
  }, [enabled, membership, cardLook, viewScope, schedule])

  useLayoutEffect(() => {
    const previous = list.current
    const keyboardOnly = searching && width === previous.width
    if (keyboardOnly || (width === previous.width && height === previous.height)) {
      return
    }
    list.current = { ...previous, width, height, windowMoved: true }
    if (enabled) {
      schedule.begin()
    }
  }, [enabled, width, height, searching, schedule])

  const handlers = useMemo(
    () => ({
      onListLayout: (event: LayoutChangeEvent) => {
        const { restingHeight, windowMoved } = list.current
        const isSearching = latest.current.searching
        if (isSearching && !windowMoved) {
          return
        }
        list.current.restingHeight = event.nativeEvent.layout.height
        list.current.windowMoved = windowMoved && isSearching
        if (latest.current.enabled && (windowMoved || restingHeight === 0)) {
          schedule.begin()
        }
      },
      onRowLayout: (key: string, shownExpanded: boolean, event: LayoutChangeEvent) => {
        const heights = shownExpanded ? measured.current.expanded : measured.current.compact
        measured.current.shownExpanded.set(key, shownExpanded)
        heights.set(key, event.nativeEvent.layout.height)
        schedule.heightChanged()
      },
      onHeaderLayout: (sectionKey: string, event: LayoutChangeEvent) => {
        measured.current.headers.set(sectionKey, event.nativeEvent.layout.height)
        schedule.heightChanged()
      },
      onTitleProbeLayout: (event: LayoutChangeEvent) =>
        setTitleLineHeight(event.nativeEvent.layout.height),
      movement: {
        onTouchStart: () => schedule.setTouching(true),
        onTouchEnd: () => schedule.setTouching(false),
        onTouchCancel: () => schedule.setTouching(false),
        onScrollBeginDrag: () => schedule.setDragging(true),
        onScrollEndDrag: () => schedule.setDragging(false),
        onScroll: schedule.scrolled
      }
    }),
    [schedule]
  )

  return { expanded: enabled ? expanded : null, ...handlers }
}
