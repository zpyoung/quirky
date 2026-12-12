import { useCallback, useEffect, useRef, useState } from 'react'
import {
  createDomTextSearchHighlights,
  findDomTextSearchRanges,
  type DomTextSearchInstance,
  type DomTextSearchScope
} from '@/lib/dom-text-search-highlights'
import {
  CHAT_FIND_RUN_REVISION_ATTRIBUTE,
  CHAT_FIND_RUN_SELECTOR,
  CHAT_FIND_STEP_SELECTOR,
  chatFindFieldSelector,
  chatFindRunOf,
  type ChatFindRun
} from '../chat-find-reveal'
import { chatFindFieldInDetail } from '../chat-find-step-text'
import {
  chatFindStepHits,
  mergeChatFindEntries,
  sameChatFindStepHit,
  steppedChatFindIndex,
  survivingChatFindStepHit,
  type ChatFindEntry,
  type ChatFindStepHit
} from '../chat-find-step-matches'
import type { ChatWorkRunRevealTarget } from '../chat-work-run-overrides'
import { chatFindGeometry } from './chat-find-visibility'

// Must match the ::highlight() selectors in chat-find.css.
const chatFindHighlights = createDomTextSearchHighlights({
  match: 'chat-find-match',
  active: 'chat-find-active-match'
})

const TRANSCRIPT_COLUMN_SELECTOR = '[data-native-chat-transcript-column]'
const TRANSCRIPT_SCROLL_SELECTOR = '[data-native-chat-scroll]'
/** Row chrome that only shows on hover (timestamps, copy): marked, so counts never follow the mouse. */
const SKIPPED_TEXT_SELECTOR = '.sr-only, [hidden], [data-native-chat-find-skip]'
/** A streamed reply's text node while its words fade in: each new word is its own element. */
const WORD_GROUP_SELECTOR = '[data-word-group]'
/** Streamed text with no match in it grows every frame; re-searching it this often is plenty. */
const TEXT_GROWTH_SEARCH_DELAY_MS = 120

/** Text growing in place: a text node rewritten, words drawn into or settled in a word group, or
 *  a run's step text revised. */
function isTextGrowth(record: MutationRecord): boolean {
  return (
    record.type === 'characterData' ||
    (record.type === 'attributes' && record.attributeName === CHAT_FIND_RUN_REVISION_ATTRIBUTE) ||
    (record.type === 'childList' &&
      record.target instanceof Element &&
      record.target.matches(WORD_GROUP_SELECTOR))
  )
}

function holdsMatch(node: Node, matchNodes: ReadonlySet<Node>): boolean {
  return (
    matchNodes.has(node) ||
    Array.from(node.childNodes).some((child) => holdsMatch(child, matchNodes))
  )
}

function hiddenFromReader(element: HTMLElement): boolean {
  return (
    element.closest(SKIPPED_TEXT_SELECTOR) !== null ||
    (typeof element.checkVisibility === 'function' &&
      !element.checkVisibility({ visibilityProperty: true }))
  )
}

/** The drawn transcript, less work run steps: find counts those from their text instead. */
function visibleTextScope(reuse: Range[]): DomTextSearchScope {
  const rejected = new Map<HTMLElement, boolean>()
  return {
    rejectElement: (element) => {
      let reject = rejected.get(element)
      if (reject === undefined) {
        reject = element.closest(CHAT_FIND_STEP_SELECTOR) !== null || hiddenFromReader(element)
        rejected.set(element, reject)
      }
      return reject
    },
    // Highlighted code and fading reply words split text into spans; match across them.
    joinedTextSelector: `code, ${WORD_GROUP_SELECTOR}`,
    reuse
  }
}

/** One drawn step field, matched as the single string its step text holds. */
const STEP_FIELD_SCOPE: DomTextSearchScope = {
  rejectElement: hiddenFromReader,
  joinedTextSelector: '[data-chat-find-field]'
}

type FoundRun = { element: HTMLElement; end: Range; run: ChatFindRun }

type FindEntry = ChatFindEntry<Range, FoundRun>

/** The drawn text a match covers: a DOM match always, a step match only while its step draws it. */
type FindMatch = { entry: FindEntry; range: Range | null }

/** The active match, kept across re-searches: a place in the drawn text, or a hit in a step. */
type ActiveMatch =
  | { kind: 'dom'; node: Node; offset: number }
  | { kind: 'step'; hit: ChatFindStepHit }

function activeOf(match: FindMatch | undefined): ActiveMatch | null {
  if (!match) {
    return null
  }
  const { entry } = match
  return entry.kind === 'dom'
    ? { kind: 'dom', node: entry.dom.startContainer, offset: entry.dom.startOffset }
    : { kind: 'step', hit: entry.hit }
}

function sameActive(a: ActiveMatch | null, b: ActiveMatch | null): boolean {
  if (a === null || b === null) {
    return a === b
  }
  if (a.kind === 'dom') {
    return b.kind === 'dom' && a.node === b.node && a.offset === b.offset
  }
  return b.kind === 'step' && sameChatFindStepHit(a.hit, b.hit)
}

/** Work runs drawn in the column, in document order, with the step text each published. */
function foundRuns(column: HTMLElement): FoundRun[] {
  return Array.from(column.querySelectorAll<HTMLElement>(CHAT_FIND_RUN_SELECTOR)).flatMap(
    (element) => {
      const run = chatFindRunOf(element)
      if (
        !run ||
        hiddenFromReader(element) ||
        element.parentElement?.closest(CHAT_FIND_STEP_SELECTOR)
      ) {
        return []
      }
      const end = document.createRange()
      end.selectNodeContents(element)
      end.collapse(false)
      return [{ element, end, run }]
    }
  )
}

/** Where each step hit draws right now, if its step and field are on screen. */
function drawnStepRanges(
  found: FoundRun,
  hits: readonly ChatFindStepHit[],
  query: string
): (Range | null)[] {
  if (hits.length === 0) {
    return []
  }
  const steps = new Map<string, HTMLElement>()
  for (const element of found.element.querySelectorAll<HTMLElement>(CHAT_FIND_STEP_SELECTOR)) {
    const key = element.dataset.chatFindStep
    if (key !== undefined && !steps.has(key)) {
      steps.set(key, element)
    }
  }
  const byField = new Map<string, Range[]>()
  return hits.map((hit) => {
    const id = `${hit.stepKey}\u0000${hit.field}`
    let ranges = byField.get(id)
    if (!ranges) {
      const field = steps
        .get(hit.stepKey)
        ?.querySelector<HTMLElement>(chatFindFieldSelector(hit.field))
      ranges = field ? findDomTextSearchRanges(field, query, STEP_FIELD_SCOPE) : []
      byField.set(id, ranges)
    }
    return ranges[hit.occurrence] ?? null
  })
}

/** The first match the reader can see; else the first below the view; else the last. */
function firstVisibleMatch(
  matches: readonly FindMatch[],
  scroller: Element | null,
  bar: DOMRectReadOnly | null
): { index: number; inView: boolean } {
  if (matches.length === 0) {
    return { index: -1, inView: false }
  }
  if (!scroller) {
    return { index: 0, inView: false }
  }
  const geometry = chatFindGeometry(scroller)
  const viewTop = scroller.getBoundingClientRect().top
  let below = -1
  for (const [index, { entry, range }] of matches.entries()) {
    const rect = range
      ? range.getBoundingClientRect()
      : entry.kind === 'step'
        ? entry.run.element.getBoundingClientRect()
        : null
    if (!rect || rect.bottom < viewTop) {
      continue
    }
    if (range && geometry.inView(range, bar)) {
      return { index, inView: true }
    }
    if (below === -1 && rect.top >= viewTop) {
      below = index
    }
  }
  return { index: below === -1 ? matches.length - 1 : below, inView: false }
}

/** After the transcript changed: the same match if it survived, else the next one after it;
 *  -1 when nothing ties the old match to the new list. */
function survivingMatchIndex(matches: readonly FindMatch[], active: ActiveMatch): number {
  if (active.kind === 'step') {
    return survivingChatFindStepHit(
      matches.map((match) => match.entry),
      active.hit
    )
  }
  if (!active.node.isConnected) {
    return -1
  }
  const exact = matches.findIndex(
    ({ entry }) =>
      entry.kind === 'dom' &&
      entry.dom.startContainer === active.node &&
      entry.dom.startOffset === active.offset
  )
  if (exact !== -1) {
    return exact
  }
  const point = document.createRange()
  point.setStart(active.node, Math.min(active.offset, active.node.textContent?.length ?? 0))
  const after = matches.findIndex(({ entry }) => {
    const at = entry.kind === 'dom' ? entry.dom : entry.run.end
    return at.compareBoundaryPoints(Range.START_TO_START, point) >= 0
  })
  return after === -1 ? matches.length - 1 : after
}

export type ChatFindMatches = {
  matchCount: number
  /** -1 when there is no match. */
  activeIndex: number
  step: (direction: 1 | -1) => void
}

/**
 * Searches the chat transcript and keeps the matches current while it streams and scrolls. Drawn
 * text is searched in the DOM; work run steps are searched from their text, so a folded step
 * counts the same as an open one. Making a step's match active opens its run and step until find
 * moves on or closes, unless the reader toggles them meanwhile.
 */
export function useChatFindMatches({
  rootRef,
  barRef,
  query,
  isVisible,
  revealMatch
}: {
  rootRef: React.RefObject<HTMLDivElement | null>
  barRef: React.RefObject<HTMLElement | null>
  query: string
  isVisible: boolean
  revealMatch: (match: Range) => void
}): ChatFindMatches {
  const [instance] = useState<DomTextSearchInstance>(() => ({}))
  const [matchCount, setMatchCount] = useState(0)
  const [activeIndex, setActiveIndex] = useState(-1)
  const matchesRef = useRef<readonly FindMatch[]>([])
  const domRangesRef = useRef<readonly Range[]>([])
  const activeIndexRef = useRef(-1)
  const activeRef = useRef<ActiveMatch | null>(null)
  const searchedQueryRef = useRef<string | null>(null)
  // Text nodes holding a match: React rewrites a growing node whole, which collapses its ranges.
  const matchNodesRef = useRef<ReadonlySet<Node>>(new Set())
  /** The step find opened, and the chat's setter that opened it. */
  const shownStepRef = useRef<{
    target: ChatWorkRunRevealTarget
    reveal: NonNullable<ChatFindRun['reveal']>
  } | null>(null)
  /** A match to bring into view once its step draws and the layout settles. */
  const pendingRevealRef = useRef<ActiveMatch | null>(null)

  const showStep = useCallback((entry: FindEntry | undefined) => {
    const reveal = entry?.kind === 'step' ? entry.run.run.reveal : undefined
    const target =
      entry?.kind === 'step' && reveal
        ? { stepKey: entry.hit.stepKey, detail: chatFindFieldInDetail(entry.hit.field) }
        : null
    const shown = shownStepRef.current
    if (
      shown &&
      target &&
      shown.reveal === reveal &&
      shown.target.stepKey === target.stepKey &&
      shown.target.detail === target.detail
    ) {
      return false
    }
    if (shown && shown.reveal !== reveal) {
      shown.reveal(null)
    }
    if (target && reveal) {
      reveal(target)
      shownStepRef.current = { target, reveal }
    } else {
      shownStepRef.current = null
    }
    return shown !== null || target !== null
  }, [])

  /** Makes a match active. With `bringIntoView`, scrolls to it now if it draws, and again once
   *  any disclosure this changed has laid out. */
  const activate = useCallback(
    (matches: readonly FindMatch[], index: number, bringIntoView: boolean) => {
      const match = matches[index]
      activeIndexRef.current = index
      activeRef.current = activeOf(match)
      const disclosureChanged = showStep(match?.entry)
      chatFindHighlights.setActive(instance, match?.range ?? undefined)
      setActiveIndex(index)
      if (!bringIntoView || !match) {
        return
      }
      if (match.range) {
        revealMatch(match.range)
      }
      pendingRevealRef.current = !match.range || disclosureChanged ? activeRef.current : null
    },
    [instance, revealMatch, showStep]
  )

  const search = useCallback(() => {
    const root = rootRef.current
    const column = root?.querySelector<HTMLElement>(TRANSCRIPT_COLUMN_SELECTOR)
    const scroller = root?.querySelector(TRANSCRIPT_SCROLL_SELECTOR) ?? null
    const found = column
      ? findDomTextSearchRanges(column, query, visibleTextScope([...domRangesRef.current]))
      : []
    const geometry = scroller ? chatFindGeometry(scroller) : null
    const domRanges = geometry ? found.filter((match) => !geometry.clippedAway(match)) : found
    const runs = column && query ? foundRuns(column) : []
    const runHits = runs.map((run) => ({ run, hits: chatFindStepHits(run.run.steps, query) }))
    const drawn = new Map(runHits.map(({ run, hits }) => [run, drawnStepRanges(run, hits, query)]))
    const entries = mergeChatFindEntries(
      domRanges,
      runHits,
      (range, run) => range.compareBoundaryPoints(Range.START_TO_START, run.end) < 0
    )
    const stepOrdinal = new Map<FoundRun, number>()
    const matches: FindMatch[] = entries.map((entry) => {
      if (entry.kind === 'dom') {
        return { entry, range: entry.dom }
      }
      const ordinal = stepOrdinal.get(entry.run) ?? 0
      stepOrdinal.set(entry.run, ordinal + 1)
      return { entry, range: drawn.get(entry.run)?.[ordinal] ?? null }
    })
    const ranges = matches.flatMap((match) => (match.range ? [match.range] : []))
    const newQuery = searchedQueryRef.current !== query
    searchedQueryRef.current = query
    matchesRef.current = matches
    domRangesRef.current = domRanges
    matchNodesRef.current = new Set(
      ranges.flatMap((range) => [range.startContainer, range.endContainer])
    )
    chatFindHighlights.setMatches(instance, ranges)
    setMatchCount(matches.length)
    const active = activeRef.current
    const surviving = !newQuery && active ? survivingMatchIndex(matches, active) : -1
    if (surviving !== -1) {
      const pending = pendingRevealRef.current
      const settles = pending !== null && sameActive(pending, activeOf(matches[surviving]))
      activate(matches, surviving, false)
      const range = matches[surviving]?.range
      if (!settles || range) {
        pendingRevealRef.current = null
      }
      if (settles && range) {
        revealMatch(range)
      }
      return
    }
    // A new query, or the active match left the transcript: start from what is on screen.
    pendingRevealRef.current = null
    const bar = barRef.current?.getBoundingClientRect() ?? null
    const first = firstVisibleMatch(matches, scroller, bar)
    activate(matches, first.index, newQuery && first.index !== -1 && !first.inView)
  }, [activate, barRef, instance, query, revealMatch, rootRef])

  useEffect(() => {
    const root = rootRef.current
    if (!isVisible || !root) {
      return
    }
    search()
    if (!query || typeof MutationObserver === 'undefined') {
      return
    }
    let frame: number | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const runSearch = (): void => {
      if (frame !== null) {
        cancelAnimationFrame(frame)
        frame = null
      }
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      search()
    }
    let column = root.querySelector(TRANSCRIPT_COLUMN_SELECTOR)
    const observer = new MutationObserver((records) => {
      const current = root.querySelector(TRANSCRIPT_COLUMN_SELECTOR)
      const changed = records.filter((record) => current?.contains(record.target))
      const replaced = current !== column
      column = current
      if (!replaced && changed.length === 0) {
        return
      }
      // Rows mounting or opening, and text that held a match (its ranges just collapsed), are
      // re-searched before the next paint; other text growing in place can wait.
      const now =
        replaced ||
        changed.some(
          (record) =>
            !isTextGrowth(record) ||
            matchNodesRef.current.has(record.target) ||
            Array.from(record.removedNodes).some((node) => holdsMatch(node, matchNodesRef.current))
        )
      if (now) {
        frame ??= requestAnimationFrame(runSearch)
      } else {
        timer ??= setTimeout(runSearch, TEXT_GROWTH_SEARCH_DELAY_MS)
      }
    })
    // A disclosure opens with a height animation (not a mutation): what it cut off at first shows at its end.
    const onAnimationEnd = (event: Event): void => {
      if (event.target instanceof Node && column?.contains(event.target)) {
        frame ??= requestAnimationFrame(runSearch)
      }
    }
    root.addEventListener('animationend', onAnimationEnd)
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      // Disclosures and step text; row positioning writes `style` on every scroll and is not a content change.
      attributeFilter: ['hidden', 'open', 'data-state', CHAT_FIND_RUN_REVISION_ATTRIBUTE]
    })
    return () => {
      observer.disconnect()
      root.removeEventListener('animationend', onAnimationEnd)
      if (frame !== null) {
        cancelAnimationFrame(frame)
      }
      if (timer !== null) {
        clearTimeout(timer)
      }
    }
  }, [isVisible, query, rootRef, search])

  useEffect(
    () => () => {
      chatFindHighlights.clear(instance)
      shownStepRef.current?.reveal(null)
      shownStepRef.current = null
    },
    [instance]
  )

  const step = useCallback(
    (direction: 1 | -1) => {
      // A row that unmounted since the last search leaves collapsed ranges: refresh first.
      if (matchesRef.current.some((match) => match.range?.collapsed)) {
        search()
      }
      const matches = matchesRef.current
      const index = steppedChatFindIndex(activeIndexRef.current, direction, matches.length)
      if (index !== -1) {
        activate(matches, index, true)
      }
    },
    [activate, search]
  )

  return { matchCount, activeIndex, step }
}
