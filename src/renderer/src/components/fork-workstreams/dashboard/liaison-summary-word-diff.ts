export type WordDiffSegment = { kind: 'same' | 'added' | 'removed'; text: string }

function words(text: string): string[] {
  return text.split(/\s+/).filter((word) => word !== '')
}

function pushSegment(
  segments: WordDiffSegment[],
  kind: WordDiffSegment['kind'],
  word: string
): void {
  const last = segments.at(-1)
  if (last?.kind === kind) {
    last.text = `${last.text} ${word}`
    return
  }
  segments.push({ kind, text: word })
}

/**
 * A word-level diff of `before` against `after`, with neighbouring words of one kind merged. Built
 * on the longest common subsequence, so a reworded sentence shows as one removal and one addition.
 */
export function diffWords(before: string, after: string): WordDiffSegment[] {
  const a = words(before)
  const b = words(after)
  const common: number[][] = Array.from({ length: a.length + 1 }, () =>
    Array.from({ length: b.length + 1 }, () => 0)
  )
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      common[i][j] =
        a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1])
    }
  }
  const segments: WordDiffSegment[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      pushSegment(segments, 'same', a[i])
      i += 1
      j += 1
    } else if (common[i + 1][j] >= common[i][j + 1]) {
      pushSegment(segments, 'removed', a[i])
      i += 1
    } else {
      pushSegment(segments, 'added', b[j])
      j += 1
    }
  }
  for (; i < a.length; i += 1) {
    pushSegment(segments, 'removed', a[i])
  }
  for (; j < b.length; j += 1) {
    pushSegment(segments, 'added', b[j])
  }
  return segments
}
