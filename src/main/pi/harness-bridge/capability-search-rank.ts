const SAYS_NOTHING = new Set(['and', 'for', 'from', 'the', 'this', 'that', 'with'])

const wordsOf = (text: string): string[] => [
  ...new Set(
    (text.toLowerCase().match(/[a-z0-9]{3,}|[^\p{ASCII}]{2,}/gu) ?? []).filter(
      (word) => !SAYS_NOTHING.has(word)
    )
  )
]

/**
 * The entries that share a word with `query`, best first. A match in the name counts double, and a
 * query that is just a name finds only that one.
 */
export function rankByWords<Entry extends { name: string; description: string }>(
  query: string,
  entries: readonly Entry[]
): Entry[] {
  const exact = entries.filter(({ name }) => name === query.trim())
  if (exact.length > 0) {
    return exact
  }
  const asked = wordsOf(query)
  // "issues" finds "issue", and the other way around.
  const hits = (text: string): number => {
    const words = wordsOf(text)
    return asked.filter((word) =>
      words.some((other) => other.startsWith(word) || word.startsWith(other))
    ).length
  }
  return entries
    .map((entry) => ({ entry, score: hits(entry.name) * 2 + hits(entry.description) }))
    .filter(({ score }) => score > 0)
    .toSorted((a, b) => b.score - a.score)
    .map(({ entry }) => entry)
}
