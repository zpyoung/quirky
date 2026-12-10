export type MarkdownCodeSpanScanner = {
  findSpanEnd: (index: number) => number | null
}

/** Match backtick runs by width in one pass, including runs inside the resulting literal code. */
export function createRawMarkdownCodeSpanScanner(content: string): MarkdownCodeSpanScanner {
  const previous = new Map<number, number>()
  const closing = new Map<number, number>()
  for (const run of content.matchAll(/`+/g)) {
    const length = run[0].length
    const opener = previous.get(length)
    if (opener !== undefined) {
      closing.set(opener, run.index + length)
    }
    previous.set(length, run.index)
  }
  return { findSpanEnd: (index) => closing.get(index) ?? null }
}
