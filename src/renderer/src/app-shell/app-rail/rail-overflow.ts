const STRIPE_TOP_BOTTOM_PADDING = 12
const STRIPE_DIVIDERS_AND_SPACING = 14
const RAIL_ITEM_HEIGHT = 36

export function railOverflow(
  height: number | null,
  leftTools: number,
  rightTools: number,
  pages: number
) {
  const heightForItems =
    height === null ? Infinity : height - STRIPE_TOP_BOTTOM_PADDING - STRIPE_DIVIDERS_AND_SPACING
  const capacity = Math.max(0, Math.floor(heightForItems / RAIL_ITEM_HEIGHT))
  // Account and More must fit even at the minimum window height.
  const leftCapacity = Math.max(0, capacity - 2)
  return {
    leftTools: Math.min(leftTools, leftCapacity),
    rightTools: Math.min(rightTools, capacity),
    pages: Math.min(pages, Math.max(0, leftCapacity - leftTools))
  }
}
