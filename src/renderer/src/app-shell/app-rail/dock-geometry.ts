import {
  DOCK_DIMENSIONS,
  type DockDimension,
  type DockLayout,
  type DockOpenTools,
  type DockSlot
} from './dock-layout'

const GAP = 4
const CENTER_MIN_WIDTH = 240
const CENTER_MIN_HEIGHT = 120
const COMPACT_FRAME_WIDTH = 560

type DockRect = { left: number; top: number; width: number; height: number }
export type DockHandle = {
  dimension: DockDimension
  axis: 'x' | 'y'
  direction: 1 | -1
  rect: DockRect
  value: number
  min: number
  max: number
  unitsPerPixel: number
}

export function dockGeometry(
  open: DockOpenTools,
  sizes: DockLayout['sizes'],
  width: number,
  height: number
) {
  const showColumns = width >= COMPACT_FRAME_WIDTH
  const hasLeft = showColumns && Boolean(open['left-top'] || open['left-bottom'])
  const hasRight = showColumns && Boolean(open['right-top'] || open['right-bottom'])
  const hasBottom = Boolean(open['bottom-left'] || open['bottom-right'])
  const sideBudget = Math.max(
    0,
    width - CENTER_MIN_WIDTH - (Number(hasLeft) + Number(hasRight)) * GAP
  )
  const requestedSideWidth = (hasLeft ? sizes.leftWidth : 0) + (hasRight ? sizes.rightWidth : 0)
  const sideScale = requestedSideWidth > sideBudget ? sideBudget / requestedSideWidth : 1
  const leftWidth = hasLeft ? Math.round(sizes.leftWidth * sideScale) : 0
  const rightWidth = hasRight ? Math.floor(sizes.rightWidth * sideScale) : 0
  const leftEnd = hasLeft ? leftWidth + GAP : 0
  const rightStart = width - rightWidth
  const bottomMax = Math.max(0, height - CENTER_MIN_HEIGHT - GAP)
  const bottomHeight = hasBottom ? Math.min(sizes.bottomHeight, bottomMax) : 0
  const topHeight = Math.max(0, height - (hasBottom ? bottomHeight + GAP : 0))
  const center = {
    left: leftEnd,
    top: 0,
    width: Math.max(0, rightStart - (hasRight ? GAP : 0) - leftEnd),
    height: topHeight
  }
  const handles: DockHandle[] = []
  const slots: Partial<Record<DockSlot, DockRect>> = {}

  function addHandle(
    dimension: DockDimension,
    axis: DockHandle['axis'],
    direction: DockHandle['direction'],
    rect: DockRect,
    value: number,
    max: number,
    unitsPerPixel = 1
  ): void {
    const limit = DOCK_DIMENSIONS[dimension]
    if (max <= limit.min) {
      return
    }
    handles.push({
      dimension,
      axis,
      direction,
      rect,
      value,
      min: limit.min,
      max: Math.min(max, limit.max),
      unitsPerPixel
    })
  }

  function addPair(
    first: DockSlot,
    second: DockSlot,
    rect: DockRect,
    dimension: DockDimension,
    axis: DockHandle['axis']
  ): void {
    if (!open[first] || !open[second]) {
      if (open[first] || open[second]) {
        slots[open[first] ? first : second] = rect
      }
      return
    }
    const total = Math.max(0, (axis === 'x' ? rect.width : rect.height) - GAP)
    const start = Math.round((total * sizes[dimension]) / 100)
    if (axis === 'x') {
      slots[first] = { ...rect, width: start }
      slots[second] = { ...rect, left: rect.left + start + GAP, width: total - start }
      if (total > 0) {
        addHandle(
          dimension,
          axis,
          1,
          { ...rect, left: rect.left + start, width: GAP },
          sizes[dimension],
          80,
          100 / total
        )
      }
    } else {
      slots[first] = { ...rect, height: start }
      slots[second] = { ...rect, top: rect.top + start + GAP, height: total - start }
      if (total > 0) {
        addHandle(
          dimension,
          axis,
          1,
          { ...rect, top: rect.top + start, height: GAP },
          sizes[dimension],
          80,
          100 / total
        )
      }
    }
  }

  if (hasLeft) {
    addPair(
      'left-top',
      'left-bottom',
      { left: 0, top: 0, width: leftWidth, height: topHeight },
      'leftSplit',
      'y'
    )
    addHandle(
      'leftWidth',
      'x',
      1,
      { left: leftWidth, top: 0, width: GAP, height: topHeight },
      leftWidth,
      sideBudget - rightWidth
    )
  }
  if (hasRight) {
    addPair(
      'right-top',
      'right-bottom',
      { left: rightStart, top: 0, width: rightWidth, height: topHeight },
      'rightSplit',
      'y'
    )
    addHandle(
      'rightWidth',
      'x',
      -1,
      { left: rightStart - GAP, top: 0, width: GAP, height: topHeight },
      rightWidth,
      sideBudget - leftWidth
    )
  }
  if (hasBottom) {
    addPair(
      'bottom-left',
      'bottom-right',
      { left: 0, top: topHeight + GAP, width, height: bottomHeight },
      'bottomSplit',
      'x'
    )
    addHandle(
      'bottomHeight',
      'y',
      -1,
      { left: 0, top: topHeight, width, height: GAP },
      bottomHeight,
      bottomMax
    )
  }
  return { center, slots, handles }
}
