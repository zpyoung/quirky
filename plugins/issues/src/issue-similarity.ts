import type { IssueLocation } from './issue-types'

export type IssueSimilarityInput = { title: string; location: IssueLocation | null }

const stopWords = new Set('a an the of on in at to for and or with is are be by from'.split(' '))
const JACCARD_THRESHOLD = 0.6
const CONTAINMENT_THRESHOLD = 0.8
const CONTAINMENT_MIN_TOKENS = 3
const PLURAL_STRIP_MIN_LENGTH = 4

export function normalizeIssueTitleTokens(title: string): Set<string> {
  const tokens = new Set<string>()
  for (const word of title.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (!stopWords.has(word)) {
      tokens.add(
        word.length >= PLURAL_STRIP_MIN_LENGTH && word.endsWith('s') ? word.slice(0, -1) : word
      )
    }
  }
  return tokens
}

/** Treat an exact file and line match or sufficient title overlap as a likely duplicate. */
export function issuesLookDuplicate(a: IssueSimilarityInput, b: IssueSimilarityInput): boolean {
  const first = a.location
  const second = b.location
  if (
    first?.line !== undefined &&
    second?.line !== undefined &&
    first.path === second.path &&
    first.line === second.line
  ) {
    return true
  }

  const left = normalizeIssueTitleTokens(a.title)
  const right = normalizeIssueTitleTokens(b.title)
  const smaller = left.size <= right.size ? left : right
  const larger = smaller === left ? right : left
  if (smaller.size === 0) {
    return false
  }
  let shared = 0
  for (const token of smaller) {
    if (larger.has(token)) {
      shared++
    }
  }
  const union = larger.size + smaller.size - shared
  return (
    shared / union >= JACCARD_THRESHOLD ||
    (smaller.size >= CONTAINMENT_MIN_TOKENS && shared / smaller.size >= CONTAINMENT_THRESHOLD)
  )
}
