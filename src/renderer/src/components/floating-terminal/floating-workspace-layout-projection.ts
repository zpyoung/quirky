import type { TabGroupLayoutNode } from '../../../../shared/tab-types'

export function floatingLayoutGroupIds(layout: TabGroupLayoutNode): string[] {
  return layout.type === 'leaf'
    ? [layout.groupId]
    : [...floatingLayoutGroupIds(layout.first), ...floatingLayoutGroupIds(layout.second)]
}

/** Evaluate the actual split ratios; narrowing never edits the saved tree. */
export function floatingLayoutFits(
  layout: TabGroupLayoutNode,
  width: number,
  height: number
): boolean {
  if (layout.type === 'leaf') {
    return width >= 300 && height >= 180
  }
  const ratio = layout.ratio ?? 0.5
  return layout.direction === 'horizontal'
    ? floatingLayoutFits(layout.first, (width - 4) * ratio, height) &&
        floatingLayoutFits(layout.second, (width - 4) * (1 - ratio), height)
    : floatingLayoutFits(layout.first, width, (height - 4) * ratio) &&
        floatingLayoutFits(layout.second, width, (height - 4) * (1 - ratio))
}
