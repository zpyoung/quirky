const MAX_EXCERPT = 120
const CONTEXT_BEFORE = 40

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

/** Ignores case, accents and width. The result has no line breaks, so they can separate fields. */
export const fold = (text: string): string =>
  oneLine(text)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()

export const wordsOf = (query: string): string[] => [
  ...new Set(
    fold(query)
      .split(' ')
      .filter((word) => word !== '')
  )
]

/** The text around a word, as it was written. */
export function excerptAround(text: string, word: string): string {
  const points = [...oneLine(text)]
  let folded = ''
  const last = points.findIndex((point) => {
    const from = Math.max(0, folded.length - word.length)
    folded += point === ' ' ? ' ' : fold(point)
    return folded.includes(word, from)
  })
  const before = last - word.length - CONTEXT_BEFORE
  const start = points.length > MAX_EXCERPT ? Math.max(0, before) : 0
  const end = start + MAX_EXCERPT
  return `${start > 0 ? '…' : ''}${points.slice(start, end).join('')}${end < points.length ? '…' : ''}`
}
