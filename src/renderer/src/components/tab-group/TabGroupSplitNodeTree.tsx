import { useCallback, useEffect, useRef, useState } from 'react'
import type { TabGroupLayoutNode } from '../../../../shared/tab-types'
import { useAppStore } from '../../store'
import TabGroupPanel from './TabGroupPanel'
import type { HoveredTabInsertion } from './useTabDragSplit'
import { setGroupRatioThroughLayoutOwner } from './tab-group-layout-owner-commands'

const MIN_RATIO = 0.15
const MAX_RATIO = 0.85
const MIN_STRIP_WIDTH = 120

function containsGroup(node: TabGroupLayoutNode, groupId: string): boolean {
  return node.type === 'leaf'
    ? node.groupId === groupId
    : containsGroup(node.first, groupId) || containsGroup(node.second, groupId)
}

export function ResizeHandle({
  direction,
  hidden = false,
  secondPaneMinWidth,
  onResizeStart,
  onResizeEnd,
  onRatioChange
}: {
  direction: 'horizontal' | 'vertical'
  hidden?: boolean
  secondPaneMinWidth?: number
  onResizeStart: () => void
  onResizeEnd?: () => void
  onRatioChange: (ratio: number) => void
}): React.JSX.Element {
  const isHorizontal = direction === 'horizontal'
  const [dragging, setDragging] = useState(false)
  const activeResizeCleanupRef = useRef<((updateDragging?: boolean) => void) | null>(null)

  useEffect(
    () => () => {
      activeResizeCleanupRef.current?.(false)
    },
    []
  )

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault()
      // Why: a second pointer must not steal or finalize the active gesture.
      if (activeResizeCleanupRef.current) {
        return
      }
      const handle = event.currentTarget
      const container = handle.parentElement
      if (!container) {
        return
      }
      const firstPane = handle.previousElementSibling as HTMLElement | null
      const secondPane = handle.nextElementSibling as HTMLElement | null
      if (!firstPane || !secondPane) {
        return
      }
      onResizeStart()
      setDragging(true)
      handle.setPointerCapture(event.pointerId)
      // Why: measure outside pointermove so pane writes never force a readback.
      let rect = container.getBoundingClientRect()
      const resizeObserver = new ResizeObserver(() => {
        rect = container.getBoundingClientRect()
      })
      resizeObserver.observe(container)
      let draggedRatio: number | null = null

      const onPointerMove = (moveEvent: PointerEvent): void => {
        if (moveEvent.pointerId !== event.pointerId || !handle.hasPointerCapture(event.pointerId)) {
          return
        }
        const size = isHorizontal
          ? rect.width - handle.offsetWidth
          : rect.height - handle.offsetHeight
        const position = isHorizontal ? moveEvent.clientX - rect.left : moveEvent.clientY - rect.top
        const maxRatio =
          secondPaneMinWidth === undefined
            ? MAX_RATIO
            : Math.max(MIN_RATIO, Math.min(MAX_RATIO, 1 - secondPaneMinWidth / Math.max(size, 1)))
        const clamped = Math.min(maxRatio, Math.max(MIN_RATIO, position / Math.max(size, 1)))
        draggedRatio = clamped
        // Why: direct style writes keep the drag off the store — a commit per
        // pointermove published 60-120 global store updates/s against every
        // subscriber (STA-3328). React re-applies identical flex on commit.
        firstPane.style.flex = `${clamped} 1 0%`
        secondPane.style.flex = `${1 - clamped} 1 0%`
      }

      let cleaned = false
      const cleanup = (updateDragging = true): void => {
        if (cleaned) {
          return
        }
        cleaned = true
        resizeObserver.disconnect()
        onResizeEnd?.()
        if (draggedRatio !== null) {
          onRatioChange(draggedRatio)
        }
        if (updateDragging) {
          setDragging(false)
        }
        try {
          if (handle.hasPointerCapture(event.pointerId)) {
            handle.releasePointerCapture(event.pointerId)
          }
        } catch {
          // Best effort: unmount cleanup can run after Chromium has already dropped capture.
        }
        handle.removeEventListener('pointermove', onPointerMove)
        handle.removeEventListener('pointerup', onPointerUp)
        handle.removeEventListener('pointercancel', onPointerCancel)
        handle.removeEventListener('lostpointercapture', onLostPointerCapture)
        if (activeResizeCleanupRef.current === cleanup) {
          activeResizeCleanupRef.current = null
        }
      }

      const onPointerUp = (upEvent: PointerEvent): void => {
        if (upEvent.pointerId === event.pointerId) {
          cleanup()
        }
      }

      const onPointerCancel = (cancelEvent: PointerEvent): void => {
        if (cancelEvent.pointerId === event.pointerId) {
          cleanup()
        }
      }

      const onLostPointerCapture = (lostEvent: PointerEvent): void => {
        if (lostEvent.pointerId === event.pointerId) {
          cleanup()
        }
      }

      handle.addEventListener('pointermove', onPointerMove)
      handle.addEventListener('pointerup', onPointerUp)
      handle.addEventListener('pointercancel', onPointerCancel)
      handle.addEventListener('lostpointercapture', onLostPointerCapture)
      activeResizeCleanupRef.current = cleanup
    },
    [isHorizontal, onRatioChange, onResizeStart, onResizeEnd, secondPaneMinWidth]
  )

  return (
    <div
      className={`tab-group-split-resize-handle ${
        isHorizontal ? 'is-vertical' : 'is-horizontal'
      }${dragging ? ' is-dragging' : ''}`}
      style={{ display: hidden ? 'none' : undefined }}
      onPointerDown={onPointerDown}
    />
  )
}

function SplitNode({
  node,
  nodePath,
  projectedGroupId,
  worktreeId,
  focusedGroupId,
  isWorktreeActive,
  hasSplitGroups,
  reservedTopRightWidth,
  markdownAnnotationsEnabled,
  touchesTopEdge,
  touchesRightEdge,
  touchesLeftEdge,
  touchesBottomEdge,
  suppressLeftBorder,
  suppressRightBorder,
  suppressBottomBorder,
  isTabDragActive,
  hoveredTabInsertion
}: {
  node: TabGroupLayoutNode
  nodePath: string
  projectedGroupId?: string
  worktreeId: string
  focusedGroupId?: string
  isWorktreeActive: boolean
  hasSplitGroups: boolean
  reservedTopRightWidth?: number
  markdownAnnotationsEnabled: boolean
  touchesTopEdge: boolean
  touchesRightEdge: boolean
  touchesLeftEdge: boolean
  touchesBottomEdge: boolean
  suppressLeftBorder: boolean
  suppressRightBorder: boolean
  suppressBottomBorder: boolean
  isTabDragActive: boolean
  hoveredTabInsertion: HoveredTabInsertion | null
}): React.JSX.Element {
  const recordFeatureInteraction = useAppStore((state) => state.recordFeatureInteraction)

  if (node.type === 'leaf') {
    const isVisible = isWorktreeActive && (!projectedGroupId || node.groupId === projectedGroupId)
    return (
      <TabGroupPanel
        groupId={node.groupId}
        worktreeId={worktreeId}
        isVisible={isVisible}
        // Why: hidden worktrees stay mounted so their PTYs and split layouts
        // survive worktree switches, but only the visible worktree may own the
        // global terminal shortcuts. If an offscreen group's pane stays
        // "focused", Cmd/Ctrl+W and split shortcuts can hit the wrong worktree.
        isFocused={isVisible && node.groupId === focusedGroupId}
        hasSplitGroups={hasSplitGroups}
        markdownAnnotationsEnabled={markdownAnnotationsEnabled}
        touchesRightEdge={touchesRightEdge}
        touchesLeftEdge={touchesLeftEdge}
        touchesBottomEdge={touchesBottomEdge}
        suppressLeftBorder={suppressLeftBorder}
        suppressRightBorder={suppressRightBorder}
        suppressBottomBorder={suppressBottomBorder}
        reservedRightWidth={touchesTopEdge && touchesRightEdge ? reservedTopRightWidth : undefined}
        reserveClosedExplorerToggleSpace={
          reservedTopRightWidth === undefined && touchesTopEdge && touchesRightEdge
        }
        reserveCollapsedSidebarHeaderSpace={
          reservedTopRightWidth === undefined && touchesTopEdge && touchesLeftEdge
        }
        isTabDragActive={isTabDragActive}
        hoveredTabInsertion={
          hoveredTabInsertion?.groupId === node.groupId ? hoveredTabInsertion : null
        }
      />
    )
  }

  const isHorizontal = node.direction === 'horizontal'
  const projecting = projectedGroupId !== undefined
  const ratio = node.ratio ?? 0.5
  const secondPaneMinWidth =
    !projecting &&
    isHorizontal &&
    touchesTopEdge &&
    touchesRightEdge &&
    reservedTopRightWidth !== undefined
      ? reservedTopRightWidth + MIN_STRIP_WIDTH
      : undefined

  return (
    <div
      className="flex flex-1 min-w-0 min-h-0 overflow-hidden"
      style={{ flexDirection: isHorizontal ? 'row' : 'column' }}
    >
      <div
        className="flex min-w-0 min-h-0 overflow-hidden"
        style={{
          flex: projecting ? '1 1 0%' : `${ratio} 1 0%`,
          display:
            projectedGroupId && !containsGroup(node.first, projectedGroupId) ? 'none' : undefined
        }}
      >
        <SplitNode
          node={node.first}
          nodePath={nodePath.length > 0 ? `${nodePath}.first` : 'first'}
          projectedGroupId={projectedGroupId}
          worktreeId={worktreeId}
          focusedGroupId={focusedGroupId}
          isWorktreeActive={isWorktreeActive}
          hasSplitGroups={hasSplitGroups}
          reservedTopRightWidth={reservedTopRightWidth}
          markdownAnnotationsEnabled={markdownAnnotationsEnabled}
          touchesTopEdge={touchesTopEdge}
          touchesRightEdge={isHorizontal && !projecting ? false : touchesRightEdge}
          touchesLeftEdge={touchesLeftEdge}
          touchesBottomEdge={isHorizontal || projecting ? touchesBottomEdge : false}
          suppressLeftBorder={suppressLeftBorder}
          // Why: the resize handle paints the inner seam — pane borders here
          // stack into a triple-line bar beside the divider.
          suppressRightBorder={isHorizontal && !projecting ? true : suppressRightBorder}
          suppressBottomBorder={isHorizontal || projecting ? suppressBottomBorder : true}
          isTabDragActive={isTabDragActive}
          hoveredTabInsertion={hoveredTabInsertion}
        />
      </div>
      <ResizeHandle
        direction={node.direction}
        hidden={projecting}
        secondPaneMinWidth={secondPaneMinWidth}
        onResizeStart={() => recordFeatureInteraction('terminal-panes')}
        onRatioChange={(nextRatio) =>
          // Main saves the group sizes once the drag ends.
          setGroupRatioThroughLayoutOwner(worktreeId, nodePath, nextRatio)
        }
      />
      <div
        className="flex min-w-0 min-h-0 overflow-hidden"
        style={{
          flex: projecting ? '1 1 0%' : `${1 - ratio} 1 0%`,
          display:
            projectedGroupId && !containsGroup(node.second, projectedGroupId) ? 'none' : undefined,
          minWidth:
            secondPaneMinWidth === undefined
              ? undefined
              : `min(${secondPaneMinWidth}px, ${MAX_RATIO * 100}%)`
        }}
      >
        <SplitNode
          node={node.second}
          nodePath={nodePath.length > 0 ? `${nodePath}.second` : 'second'}
          projectedGroupId={projectedGroupId}
          worktreeId={worktreeId}
          focusedGroupId={focusedGroupId}
          isWorktreeActive={isWorktreeActive}
          hasSplitGroups={hasSplitGroups}
          reservedTopRightWidth={reservedTopRightWidth}
          markdownAnnotationsEnabled={markdownAnnotationsEnabled}
          touchesTopEdge={isHorizontal || projecting ? touchesTopEdge : false}
          touchesRightEdge={touchesRightEdge}
          touchesLeftEdge={isHorizontal && !projecting ? false : touchesLeftEdge}
          touchesBottomEdge={touchesBottomEdge}
          suppressLeftBorder={isHorizontal && !projecting ? true : suppressLeftBorder}
          suppressRightBorder={suppressRightBorder}
          suppressBottomBorder={suppressBottomBorder}
          isTabDragActive={isTabDragActive}
          hoveredTabInsertion={hoveredTabInsertion}
        />
      </div>
    </div>
  )
}

/**
 * The chrome-free group tree: recursive splits, resize handles, and one TabGroupPanel per leaf.
 * The host owns the drag scope (WorkspaceTabDragLayer), outer chrome, and edge policy.
 *
 * Host contract: the tree's nodes size themselves as flex items (`flex-1`), so the host must
 * mount it in a flex container that owns its rect (WorktreeSplitSurface's `absolute inset-0
 * flex`, the floating panel's surface frame). In a block parent every pane collapses to 0px.
 */
export function TabGroupSplitNodeTree({
  layout,
  projectedGroupId,
  worktreeId,
  focusedGroupId,
  isWorktreeActive,
  isTabDragActive,
  hoveredTabInsertion,
  reservedTopRightWidth,
  markdownAnnotationsEnabled = true,
  rootTouchesBottomEdge = false
}: {
  layout: TabGroupLayoutNode
  /** Show one leaf at full size without remounting the saved tree or its focused editor. */
  projectedGroupId?: string
  worktreeId: string
  focusedGroupId?: string
  isWorktreeActive: boolean
  isTabDragActive: boolean
  hoveredTabInsertion: HoveredTabInsertion | null
  /** Width reserved for the host's controls, on the top-right strip only. */
  reservedTopRightWidth?: number
  /** Off for scratch workspaces (the floating panel) whose markdown is not a review surface. */
  markdownAnnotationsEnabled?: boolean
  /** True when the host's own chrome bounds the tree's bottom edge (no border-b to paint). */
  rootTouchesBottomEdge?: boolean
}): React.JSX.Element {
  return (
    <SplitNode
      node={layout}
      nodePath=""
      projectedGroupId={projectedGroupId}
      worktreeId={worktreeId}
      focusedGroupId={focusedGroupId}
      isWorktreeActive={isWorktreeActive}
      hasSplitGroups={layout.type === 'split' && projectedGroupId === undefined}
      reservedTopRightWidth={reservedTopRightWidth}
      markdownAnnotationsEnabled={markdownAnnotationsEnabled}
      touchesTopEdge={true}
      touchesRightEdge={true}
      touchesLeftEdge={true}
      touchesBottomEdge={rootTouchesBottomEdge}
      suppressLeftBorder={false}
      suppressRightBorder={false}
      suppressBottomBorder={false}
      isTabDragActive={isTabDragActive}
      hoveredTabInsertion={hoveredTabInsertion}
    />
  )
}
