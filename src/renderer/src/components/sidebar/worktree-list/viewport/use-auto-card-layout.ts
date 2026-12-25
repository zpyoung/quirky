import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type React from 'react'
import { useAppStore } from '@/store'
import {
  AUTO_LAYOUT_SETTLE_MS,
  AUTO_LAYOUT_VIEWPORT_MARGIN,
  fitExpandedCards,
  type AutoFitUnit
} from '../../../../../../shared/sidebar-list/auto-card-fit'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { selectWorktreeAgentActivitySummary } from '../../worktree-agent-activity-summary'
import { selectNeedsYouSet } from '../../workspace-attention/needs-you'
import { getRenderRowKey } from '../listing/render-row'
import type { RenderRow } from '../listing/render-row'
import type { WorktreeListVirtualizer } from './use-virtualizer'
import {
  ESTIMATED_COMPACT_ITEM_ROW_HEIGHT,
  ESTIMATED_DETAILED_ITEM_ROW_HEIGHT,
  WORKTREE_SIDEBAR_VIRTUAL_ROW_GAP,
  estimateRenderRowSize
} from './virtual-rows'

const NO_EXPANDED_CARDS: ReadonlySet<string> = new Set()

type CardUnit = {
  key: string
  domKey: string
  worktree: Pick<Worktree, 'id' | 'hostId'>
  rowIndex: number
}

function cardWorktreeOf(row: RenderRow): Pick<Worktree, 'id' | 'hostId'> | null {
  if (row.type === 'item') {
    return row.worktree
  }
  if (row.type === 'lineage-group') {
    return row.rows[0]?.worktree ?? null
  }
  return null
}

function sizeKey(key: string, expanded: boolean): string {
  return `${key}|${expanded ? 'expanded' : 'compact'}`
}

function sameKeys(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...left].every((key) => right.has(key))
}

/** Rows whose arrival, removal or fold should re-run the fit; a reorder alone should not. */
function listMembershipSignature(rows: readonly RenderRow[]): string {
  return rows
    .map((row) =>
      row.type === 'lineage-group'
        ? `${getRenderRowKey(row)}:${row.rows.length}`
        : getRenderRowKey(row)
    )
    .sort()
    .join('\n')
}

type AutoCardLayoutArgs = {
  enabled: boolean
  renderRows: RenderRow[]
  firstHeaderIndex: number
  virtualizer: WorktreeListVirtualizer['virtualizer']
  scrollRef: React.RefObject<HTMLDivElement | null>
  scrollElement: HTMLDivElement | null
  activeWorktreeId: string | null
  selectedWorktreeIds: ReadonlySet<string>
  /** Changes when the active view, its filters or its sort change, which re-fits like a membership change. */
  viewScope: string
}

/**
 * Which cards the Auto layout renders expanded, as host-qualified worktree keys; null when Auto is
 * off. The fit re-runs only when the list or the active view changes or a resize settles, and waits for the pointer to
 * leave the list so a card never moves under it. Agent activity alone never re-fits.
 */
export function useAutoCardLayout(args: AutoCardLayoutArgs): ReadonlySet<string> | null {
  const { enabled, renderRows, scrollRef, scrollElement, viewScope } = args
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(NO_EXPANDED_CARDS)
  const argsRef = useRef(args)
  const unitsRef = useRef<CardUnit[]>([])
  const measuredHeightsRef = useRef(new Map<string, number>())
  const pointerOverRef = useRef(false)
  const refitPendingRef = useRef(false)
  const hasFitRef = useRef(false)

  const units = useMemo<CardUnit[]>(
    () =>
      renderRows.flatMap((row, rowIndex) => {
        const worktree = cardWorktreeOf(row)
        return worktree
          ? [
              {
                key: getWorktreeHostIdentity(worktree),
                domKey: getRenderRowKey(row),
                worktree,
                rowIndex
              }
            ]
          : []
      }),
    [renderRows]
  )
  const membership = useMemo(() => listMembershipSignature(renderRows), [renderRows])

  useLayoutEffect(() => {
    argsRef.current = args
    unitsRef.current = units
  })

  const refit = useCallback(() => {
    const root = scrollRef.current
    if (!root) {
      return
    }
    const current = argsRef.current
    const state = useAppStore.getState()
    const needsYou = selectNeedsYouSet(state)
    const measured = measuredHeightsRef.current
    const cardRowIndexes = new Set<number>()
    const fitUnits: AutoFitUnit[] = []
    for (const unit of unitsRef.current) {
      cardRowIndexes.add(unit.rowIndex)
      const expandedEstimate = estimateRenderRowSize(
        current.renderRows,
        unit.rowIndex,
        current.firstHeaderIndex,
        null
      )
      const compactEstimate =
        expandedEstimate - (ESTIMATED_DETAILED_ITEM_ROW_HEIGHT - ESTIMATED_COMPACT_ITEM_ROW_HEIGHT)
      const isPriority =
        unit.worktree.id === current.activeWorktreeId || current.selectedWorktreeIds.has(unit.key)
      const tier = isPriority
        ? 0
        : needsYou.has(unit.key)
          ? 1
          : selectWorktreeAgentActivitySummary(state, unit.worktree.id).hasLiveWorking
            ? 2
            : 3
      fitUnits.push({
        key: unit.key,
        tier,
        compactHeight: measured.get(sizeKey(unit.key, false)) ?? compactEstimate,
        expandedHeight: measured.get(sizeKey(unit.key, true)) ?? expandedEstimate
      })
    }
    let fixedHeight = Math.max(0, current.renderRows.length - 1) * WORKTREE_SIDEBAR_VIRTUAL_ROW_GAP
    current.renderRows.forEach((row, index) => {
      if (!cardRowIndexes.has(index)) {
        fixedHeight +=
          current.virtualizer.itemSizeCache.get(getRenderRowKey(row)) ??
          estimateRenderRowSize(current.renderRows, index, current.firstHeaderIndex, null)
      }
    })
    const next = fitExpandedCards({
      units: fitUnits,
      fixedHeight,
      viewportHeight: root.clientHeight,
      margin: AUTO_LAYOUT_VIEWPORT_MARGIN
    })
    hasFitRef.current = true
    setExpanded((previous) => (sameKeys(previous, next) ? previous : next))
  }, [scrollRef])

  const requestRefit = useCallback(() => {
    if (pointerOverRef.current && hasFitRef.current) {
      refitPendingRef.current = true
      return
    }
    refit()
  }, [refit])

  useLayoutEffect(() => {
    if (!enabled) {
      hasFitRef.current = false
      refitPendingRef.current = false
      return
    }
    requestRefit()
  }, [enabled, membership, viewScope, requestRefit])

  useLayoutEffect(() => {
    const root = scrollRef.current
    if (!enabled || !root) {
      return
    }
    const byDomKey = new Map(units.map((unit) => [unit.domKey, unit]))
    for (const element of root.querySelectorAll<HTMLElement>('[data-worktree-virtual-row-key]')) {
      const unit = byDomKey.get(element.getAttribute('data-worktree-virtual-row-key') ?? '')
      if (unit && element.offsetHeight > 0) {
        measuredHeightsRef.current.set(
          sizeKey(unit.key, expanded.has(unit.key)),
          element.offsetHeight
        )
      }
    }
  }, [enabled, expanded, units, scrollRef])

  useEffect(() => {
    if (!enabled) {
      return
    }
    // estimates seed the first fit; one settled pass after the first paint corrects it
    let secondFrame = 0
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(requestRefit)
    })
    return () => {
      window.cancelAnimationFrame(firstFrame)
      window.cancelAnimationFrame(secondFrame)
    }
  }, [enabled, requestRefit])

  useEffect(() => {
    if (!enabled || !scrollElement) {
      return
    }
    const handleEnter = (): void => {
      pointerOverRef.current = true
    }
    const handleLeave = (): void => {
      pointerOverRef.current = false
      if (refitPendingRef.current) {
        refitPendingRef.current = false
        refit()
      }
    }
    scrollElement.addEventListener('pointerenter', handleEnter)
    scrollElement.addEventListener('pointerleave', handleLeave)
    let lastHeight = scrollElement.clientHeight
    let settleTimer: number | undefined
    const observer = new ResizeObserver(() => {
      if (scrollElement.clientHeight === lastHeight) {
        return
      }
      lastHeight = scrollElement.clientHeight
      window.clearTimeout(settleTimer)
      settleTimer = window.setTimeout(requestRefit, AUTO_LAYOUT_SETTLE_MS)
    })
    observer.observe(scrollElement)
    return () => {
      scrollElement.removeEventListener('pointerenter', handleEnter)
      scrollElement.removeEventListener('pointerleave', handleLeave)
      observer.disconnect()
      window.clearTimeout(settleTimer)
    }
  }, [enabled, scrollElement, refit, requestRefit])

  return enabled ? expanded : null
}
