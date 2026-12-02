/** Chips a phone row's title line fits before the rest fold into +N. */
export const PHONE_TAG_CHIPS_SHOWN = 2

export type FoldedTagChips = { shown: string[]; hiddenCount: number }

/** The first tags whole and a count for the rest; absent tags (an older host) show nothing. */
export function foldTagChips(
  tags: readonly string[] | undefined,
  maxShown: number = PHONE_TAG_CHIPS_SHOWN
): FoldedTagChips {
  const names = (tags ?? []).filter((name) => name.trim() !== '')
  return { shown: names.slice(0, maxShown), hiddenCount: Math.max(0, names.length - maxShown) }
}
