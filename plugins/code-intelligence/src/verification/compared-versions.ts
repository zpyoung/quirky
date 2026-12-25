import type { BehaviorChange } from '../behavior/behavior-contract'
import { compareIndexes, mismatch } from '../behavior/behavior-queries'
import type { PinnedIndex } from '../flow/pinned-index'
import type { OpenIndex } from '../flow-provider'
import {
  GAP_LIMITS,
  type CitedChange,
  type ComparedVersions,
  type GapsInput
} from './verification-contract'

type Compared = { changes: BehaviorChange[]; summary: Omit<ComparedVersions, 'unlinked'> }

const notCompared = (reason: string): Compared => ({
  changes: [],
  summary: { status: 'unavailable', reason, complete: false, changesOmitted: 0, limits: [] }
})

/** What differs between two versions of these files, or why nobody can say. */
export async function compareVersions(
  { store, budget }: Pick<OpenIndex, 'store' | 'budget'>,
  { before, after }: Record<'before' | 'after', PinnedIndex | null>,
  paths: GapsInput['paths']
): Promise<Compared> {
  if (!before || !after) {
    return notCompared(before ? 'after_unavailable' : 'baseline_unavailable')
  }
  const differing = mismatch({ before: before.record, after: after.record })
  if (differing) {
    return notCompared(differing.reason)
  }
  const { status, reason, changes, omitted, limits } = await compareIndexes(
    { paths, changes: GAP_LIMITS.changes },
    { before, after },
    { store, budget }
  )
  return {
    changes,
    summary: {
      status: status === 'stale' ? 'unavailable' : status,
      ...(reason === undefined ? {} : { reason }),
      complete: status === 'ok' || status === 'empty',
      changesOmitted: omitted.high + omitted.medium + omitted.low,
      limits
    }
  }
}

export function citedChange(change: BehaviorChange): CitedChange {
  const { id, kind, materiality, capability } = change
  const linesOf = (side: BehaviorChange['before']) => {
    const [first] = side?.citations ?? []
    return first
      ? { path: first.path, range: first.range, contentDigest: first.contentDigest }
      : null
  }
  return {
    id,
    kind,
    materiality,
    path: capability.path,
    symbol: capability.symbol,
    before: linesOf(change.before),
    after: linesOf(change.after)
  }
}
