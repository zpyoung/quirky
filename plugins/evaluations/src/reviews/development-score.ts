import { DatasetProblem } from '../dataset/case-store'
import type { DatasetExperiments } from '../dataset/dataset-experiments'
import { planSubjects, REVIEW_SCORING_VERSION } from './review-plan'
import { judgeExperiment } from './review-judgement'
import { reviewResults, unknownTimes } from './review-results'
import type { ReviewStore } from './review-store'
import type { ArmMetrics } from './review-scoring'

/**
 * All that a search over reviewers may learn: totals for the candidate it asks about, on development
 * cases. It holds no case, task or finding, and it can't be asked about validation or holdout cases.
 */
export type DevelopmentScoreV1 = {
  version: 1
  /** Validation and holdout cases are scored by the same version. */
  scoringVersion: number
  candidate: string
  /** `unsettled`: a person still has to decide about some findings. */
  state: 'running' | 'unsettled' | 'settled'
  /** Null until settled, because nobody has checked it before then. */
  metrics: { all: ArmMetrics; eligible: ArmMetrics | null } | null
  /** What the metrics rest on, to compare only like with like. */
  evidence: {
    planDigest: string
    datasetDigest: string
    runner: 'sessions' | 'recorded'
    exploratory: boolean
    /** Reviews that the time in the metrics leaves out. With any, it isn't a whole total. */
    unknownTimes: number
    stopReason: string | null
  }
}

export function developmentScore(
  experiments: DatasetExperiments,
  store: ReviewStore,
  reviewId: string,
  candidate: string
): DevelopmentScoreV1 {
  const experiment = store.get(reviewId)
  const { plan, planDigest, experimentId, stopReason } = experiment
  if (plan.purpose !== 'search') {
    throw new DatasetProblem('evaluators_only')
  }
  const arm = plan.arms[planSubjects(experiment).indexOf(candidate)]
  if (!arm) {
    throw new DatasetProblem('candidate_not_registered')
  }
  if (!experimentId) {
    throw new DatasetProblem('not_approved')
  }
  const judged = judgeExperiment(experiments, store, experiment)
  const { arms, exploratory, ended, undecided } = reviewResults(experiment, judged)
  const scored = arms.find(({ armId }) => armId === arm.id)
  const state = ended ? (undecided > 0 ? 'unsettled' : 'settled') : 'running'
  return {
    version: 1,
    scoringVersion: REVIEW_SCORING_VERSION,
    candidate,
    state,
    metrics: state === 'settled' && scored ? { all: scored.all, eligible: scored.eligible } : null,
    evidence: {
      planDigest,
      datasetDigest: experiments.searchDatasetDigest(experimentId),
      runner: plan.runner.kind,
      exploratory,
      unknownTimes: unknownTimes(judged.reviews.filter(({ armId }) => armId === arm.id)),
      stopReason
    }
  }
}
