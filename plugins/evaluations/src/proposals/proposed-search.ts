import { datasetDigest } from '../dataset/experiment-basis'
import { searchObjectiveDigest, type SearchObjective } from '../evidence/search-objective'
import type { RecordedStore } from '../experiments/attempt-recording'
import { searchFileSchema, searchObjective, type SearchFile } from '../search/search-file'
import type { PlannedSearch } from '../search/search-opening'
import type { Proposal } from './proposal-record'

/** The proposal holds only the goal. This is the rest of what its search needs, by that goal. */
const PROPOSED_SEARCH = 'proposed-search'

export function putProposedSearch(
  { records, projectKey }: RecordedStore,
  objective: SearchObjective,
  file: SearchFile,
  at: number
): void {
  records.putDocument(projectKey, PROPOSED_SEARCH, searchObjectiveDigest(objective), file, at)
}

/** Null once the development cases are no longer the ones that the person was asked about. */
export function proposedSearch(
  { records, projectKey, datasets }: RecordedStore,
  { change, links }: Pick<Proposal, 'change' | 'links'>,
  operationId: string
): PlannedSearch | null {
  const stored =
    links.objectiveDigest === null
      ? null
      : records.document(projectKey, PROPOSED_SEARCH, links.objectiveDigest)
  if (change.kind !== 'objective' || stored === null) {
    return null
  }
  const file = searchFileSchema.parse(stored)
  const { id, proposalId, limits, developmentDigest } = change.objective
  const members = datasets.partitions.list()[0]?.members ?? []
  const digests = members.flatMap(({ partition, digest }) =>
    partition === 'development' ? [digest] : []
  )
  return datasetDigest('search', digests) === developmentDigest
    ? {
        operationId,
        file,
        toObjective: (dataset) =>
          searchObjective(file, {
            id,
            proposalId,
            projectKey,
            dataset,
            deadlineAt: limits.deadlineAt
          })
      }
    : null
}
