import type { IssueLocation } from './issue-types'

const STOPWORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'the',
  'of',
  'on',
  'in',
  'at',
  'to',
  'for',
  'and',
  'or',
  'with',
  'is',
  'are',
  'be',
  'by',
  'from'
])
const JACCARD_THRESHOLD = 0.6
const CONTAINMENT_THRESHOLD = 0.8
const CONTAINMENT_MIN_TOKENS = 3
const PLURAL_STRIP_MIN_LENGTH = 4

export type IssueSimilarityInput = { title: string; location: IssueLocation | null }

export function normalizeIssueTitleTokens(title: string): Set<string> {
  const tokens = new Set<string>()
  for (const raw of title.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length === 0 || STOPWORDS.has(raw)) {
      continue
    }
    tokens.add(raw.length >= PLURAL_STRIP_MIN_LENGTH && raw.endsWith('s') ? raw.slice(0, -1) : raw)
  }
  return tokens
}

/** Whether two issues are likely the same problem: similar titles, or the same file and line. */
export function issuesLookDuplicate(a: IssueSimilarityInput, b: IssueSimilarityInput): boolean {
  if (
    a.location?.line !== undefined &&
    b.location?.line !== undefined &&
    a.location.path === b.location.path &&
    a.location.line === b.location.line
  ) {
    return true
  }
  const left = normalizeIssueTitleTokens(a.title)
  const right = normalizeIssueTitleTokens(b.title)
  const smaller = Math.min(left.size, right.size)
  if (smaller === 0) {
    return false
  }
  let shared = 0
  for (const token of left) {
    if (right.has(token)) {
      shared++
    }
  }
  const union = left.size + right.size - shared
  if (shared / union >= JACCARD_THRESHOLD) {
    return true
  }
  return smaller >= CONTAINMENT_MIN_TOKENS && shared / smaller >= CONTAINMENT_THRESHOLD
}
