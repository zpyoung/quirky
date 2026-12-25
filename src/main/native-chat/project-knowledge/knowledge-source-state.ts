// What became of the source an entry was taken from. It can put an entry in doubt, never change what
// it says.

import type {
  KnowledgeResource,
  KnowledgeSourceState
} from '../../../shared/project-knowledge/project-knowledge'
import type { StoredSource } from './knowledge-records'

/** What a resource's owner says about it now; null is what it can't tell. */
export type KnowledgeSourceReport = {
  state: Exclude<KnowledgeSourceState, 'changed'>
  revision: string | null
  digest: string | null
}

/** A source that said this once isn't trusted again until a person says so. */
const LASTING: readonly KnowledgeSourceState[] = ['revoked', 'superseded']

/** Whether a source keeps its entry from being sent. A removed bookmark says nothing about it. */
export const isInDoubt = (source: StoredSource | undefined): boolean =>
  source !== undefined &&
  !source.accepted &&
  source.state !== 'current' &&
  source.state !== 'missing'

/** The source as `report` leaves it, and whether that is news to a person; null when nothing is new. */
export function sourceAfter(
  resource: KnowledgeResource,
  before: StoredSource | undefined,
  report: KnowledgeSourceReport
): { source: StoredSource; isNews: boolean } | null {
  const revision = report.revision ?? before?.revision ?? null
  const digest = report.digest ?? (before?.revision === revision ? before.digest : null)
  const isOther = revision !== null && revision !== resource.revision
  // An agent need not say what it read. Then the first content seen of that revision stands for it.
  const original = resource.digest ?? before?.original ?? (isOther ? null : digest)
  const differs = isOther || (digest !== null && original !== null && digest !== original)
  const state = report.state === 'current' && differs ? 'changed' : report.state
  if (before?.state === state && before.revision === revision && before.digest === digest) {
    return null
  }
  // Taking a bookmark away, or a source that recovers, doesn't undo what was said of it.
  if (
    before &&
    isInDoubt(before) &&
    (state === 'missing' || (state === 'current' && LASTING.includes(before.state)))
  ) {
    return null
  }
  return {
    source: { state, revision, digest, original, accepted: false },
    isNews: state !== 'current' || (before !== undefined && before.state !== 'current')
  }
}
