/** Rows within this many points of the list's end count as wholly in view. */
export const MOBILE_NATIVE_CHAT_READ_TAIL_SLOP = 24

/**
 * Which rows a native list shows to their end, from the rows it reports as at least partly in
 * view: a row with any later row also in view ends on screen, and so does the last row in view
 * once the list sits at its end. A tall row cut off at the bottom of the screen does not. Rows
 * that draw nothing are never reported in view, so they neither count nor hide a row's end.
 */
export function mobileNativeChatRowsEndingInView(
  viewable: Iterable<number>,
  atTail: boolean
): number[] {
  const shown = [...new Set(viewable)].sort((a, b) => a - b)
  return atTail ? shown : shown.slice(0, -1)
}
