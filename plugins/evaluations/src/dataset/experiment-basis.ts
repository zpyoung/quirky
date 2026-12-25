import { canonicalDigest } from '../evidence/canonical-digest'
import type { RevisionRef } from '../evidence/evidence-records'
import type { ExperimentPurpose } from './dataset-experiments'
import { contentDigest } from './evaluation-case'
import type { Freeze } from './family-partitions'

/** Names the cases of one experiment. Results on other cases can't be compared with these. */
export function datasetDigest(purpose: ExperimentPurpose, caseDigests: readonly string[]): string {
  const sorted = caseDigests.toSorted()
  return purpose === 'search' ? contentDigest(sorted) : canonicalDigest('dataset', sorted)
}

/** The only source of `basis.dataset`. A search isn't told which freeze its cases come from. */
export function experimentDataset(
  purpose: ExperimentPurpose,
  freeze: Pick<Freeze, 'freezeId' | 'number'>,
  caseDigests: readonly string[]
): RevisionRef {
  const digest = datasetDigest(purpose, caseDigests)
  return purpose === 'search'
    ? { id: `dataset-${digest.slice(0, 40)}`, revision: 1, digest }
    : { id: freeze.freezeId, revision: freeze.number, digest }
}
