import type { CaseStore } from './case-store'
import type { DatasetExperiments } from './dataset-experiments'
import type { FamilyPartitions } from './family-partitions'

export type ReleaseBlocker =
  | 'no_freeze'
  | 'holdout_too_small'
  | 'holdout_unpaired'
  | 'holdout_published'
  | 'holdout_exposed'
  | 'holdout_changed'
  | 'holdout_unverified'
  | 'not_tested_on_holdout'
  | 'results_missing'
  | 'experiment_unreplayable'

/**
 * Whether the holdout can support a release claim at all. It doesn't say that a candidate is good:
 * that is for whoever compares the results. Without `subject` it judges the dataset alone.
 */
export function releaseBlockers(
  cases: CaseStore,
  partitions: FamilyPartitions,
  experiments: DatasetExperiments,
  { freezeId, subject }: { freezeId?: string; subject?: string } = {}
): ReleaseBlocker[] {
  const freeze = freezeId ? partitions.get(freezeId) : partitions.list()[0]
  if (!freeze) {
    return ['no_freeze']
  }
  const blockers = new Set<ReleaseBlocker>()
  for (const { partition, reason } of freeze.shortfalls) {
    if (partition === 'holdout') {
      if (reason === 'unpaired_family') {
        blockers.add('holdout_unpaired')
      } else if (reason === 'answers_published') {
        blockers.add('holdout_published')
      } else {
        blockers.add('holdout_too_small')
      }
    }
  }
  const holdout = freeze.members.filter(({ partition }) => partition === 'holdout')
  for (const { caseKey, revision } of holdout) {
    const frozen = cases.get(caseKey, revision)
    for (const { kind } of frozen.exposures) {
      blockers.add(kind === 'published' ? 'holdout_published' : 'holdout_exposed')
    }
    if (frozen.status !== 'admitted' || cases.get(caseKey).revision !== revision) {
      blockers.add('holdout_changed')
    } else if (frozen.verified !== 'passed') {
      blockers.add('holdout_unverified')
    }
  }
  if (subject !== undefined) {
    const qualification = experiments.list().find(
      (experiment) =>
        experiment.freezeId === freeze.freezeId &&
        experiment.purpose === 'qualification' &&
        // The other one, if any, is the baseline.
        experiment.subjects[0] === subject
    )
    if (!qualification) {
      blockers.add('not_tested_on_holdout')
    } else {
      if (qualification.unreplayableReason) {
        blockers.add('experiment_unreplayable')
      }
      const measured = new Set(
        experiments
          .evaluatorResults(qualification.experimentId)
          .filter((result) => result.subject === subject && result.outcome !== 'unavailable')
          .map(({ caseKey }) => caseKey)
      )
      if (holdout.some(({ caseKey }) => !measured.has(caseKey))) {
        blockers.add('results_missing')
      }
    }
  }
  return [...blockers]
}
