export const COMBINED_DIFF_FILE_TREE_MIN_WIDTH = 200
export const COMBINED_DIFF_FILE_TREE_DEFAULT_WIDTH = 256
export const COMBINED_DIFF_FILE_TREE_MIN_DIFF_WIDTH = 200
export const COMBINED_DIFF_FILE_TREE_MAX_WIDTH = 640
export const COMBINED_DIFF_FILE_TREE_RESIZE_STEP = 16

export function computeCombinedDiffFileTreeWidthBounds(containerWidth: number): {
  maxWidth: number
  minWidth: number
} {
  let minWidth = COMBINED_DIFF_FILE_TREE_MIN_WIDTH
  let maxWidth = COMBINED_DIFF_FILE_TREE_MAX_WIDTH
  // A hidden pane reports zero, so leave its saved width unconstrained by the container.
  if (Number.isFinite(containerWidth) && containerWidth > 0) {
    maxWidth = Math.min(maxWidth, containerWidth - COMBINED_DIFF_FILE_TREE_MIN_DIFF_WIDTH)
    if (maxWidth < minWidth) {
      // An even split keeps both panes visible when their minimum widths cannot fit.
      minWidth = Math.floor(containerWidth / 2)
      maxWidth = minWidth
    }
  }
  return { maxWidth, minWidth }
}

export function clampCombinedDiffFileTreeWidth(
  width: unknown,
  containerWidth?: number,
  fallback = COMBINED_DIFF_FILE_TREE_DEFAULT_WIDTH
): number {
  if (typeof width === 'number' && Number.isFinite(width)) {
    const { minWidth, maxWidth } = computeCombinedDiffFileTreeWidthBounds(containerWidth ?? 0)
    return Math.max(minWidth, Math.min(width, maxWidth))
  }
  return fallback
}
