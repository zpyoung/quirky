/** Rows within this many points of the list's end count as wholly in view. */
export const MOBILE_NATIVE_CHAT_READ_TAIL_SLOP = 24

/**
 * Which rows a native list shows to their end, from the rows it reports as at least partly in
 * view: a row whose next row is also in view ends on screen, and so does the last row once the
 * list sits at its end. A tall row cut off at the bottom of the screen does not.
 */
export function mobileNativeChatRowsEndingInView(
  viewable: Iterable<number>,
  rowCount: number,
  atTail: boolean
): number[] {
  const shown = new Set(viewable)
  return [...shown]
    .filter((index) => shown.has(index + 1) || (index === rowCount - 1 && atTail))
    .sort((a, b) => a - b)
}
