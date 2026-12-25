import { useAppStore } from '@/store'
import type { PRInfo } from '../../../../../shared/github/pull-request-types'

/**
 * The shown PR when a lookup that resolved null had failed: fetchPRForBranch swallows a failed
 * call and leaves the cached PR, while a real no-PR answer clears it.
 */
export function pullRequestKeptAfterFailedLookup(args: {
  shownPR: PRInfo | null
  prCacheKey: string
  linkedPR: number | null
}): PRInfo | null {
  const kept = args.shownPR ? useAppStore.getState().prCache[args.prCacheKey]?.data : null
  return kept && (args.linkedPR === null || kept.number === args.linkedPR) ? kept : null
}
