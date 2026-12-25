import { contentDigest, type EvaluationCase } from '../dataset/evaluation-case'
import type { Partition } from '../dataset/family-partitions'
import { judgeBehavior } from '../reviews/claim-judgement'
import { recordedReviewer } from '../reviews/recorded-reviewer'
import { decideFinding, judgeExperiment, nextUndecided } from '../reviews/review-judgement'
import { parseReviewPlan, type Recording, type ReviewPlan } from '../reviews/review-plan'
import type { Finding } from '../reviews/review-report'
import { reviewResults } from '../reviews/review-results'
import { ReviewRuns } from '../reviews/review-runs'
import { ReviewStore } from '../reviews/review-store'
import type { Reviewer } from '../reviews/reviewer'
import { openDatasetFixture } from './dataset-fixture'
import { EvaluationsDb } from '../store/evaluations-db'

export const reviewerArm = (id: string, prompt: string) => ({
  id,
  name: `Reviewer ${id}`,
  prompt,
  skills: [],
  agent: 'claude',
  model: 'model-1',
  effort: 'high',
  tools: ['read', 'run checks']
})

/** Two reviewers that differ only in their prompt, `a` and `b`. */
export function comparisonPlan(changes: Partial<ReviewPlan> = {}): ReviewPlan {
  return parseReviewPlan({
    format: 'quirky.reviewer-experiment',
    version: 1,
    name: 'Prompt a or prompt b',
    purpose: 'search',
    arms: [reviewerArm('a', 'Review the change.'), reviewerArm('b', 'Review the change twice.')],
    change: { setting: 'prompt', why: 'Does looking twice help?' },
    repeats: 1,
    eligible: null,
    rubric: { version: 1, lineWindow: 3, sharedWords: 2 },
    budget: { maxReviews: 100, minutesPerReview: 10, maxSpend: null },
    runner: { kind: 'recorded', source: 'Written for this test.', recordings: [] },
    ...changes
  })
}

/** What reviewer `id` answers about a case. Null stands for a review that ran out of time. */
export function recording(
  { participant }: EvaluationCase,
  id: string,
  findings: Finding[] | null,
  repeat = 1
): Recording {
  return {
    input: contentDigest(participant),
    arm: id,
    repeat,
    ended: findings ? 'answered' : 'timed-out',
    report: findings ? { version: 1, findings } : null,
    durationMs: 60_000,
    spend: { currency: 'USD', micros: '100000' }
  }
}

export const recorded = (recordings: Recording[]): ReviewPlan['runner'] => ({
  kind: 'recorded',
  source: 'Written for this test.',
  recordings
})

/** Frozen cases and the code that compares reviewers on them. */
export async function openComparisonFixture(
  cases: readonly [EvaluationCase, Partition][],
  {
    reviewer,
    now,
    pick,
    directory
  }: {
    reviewer?: Reviewer
    now?: () => number
    pick?: (below: number) => number
    directory?: string
  } = {}
) {
  const datasets = await openDatasetFixture(new EvaluationsDb(directory ?? null))
  for (const [value] of cases) {
    datasets.admit(value)
  }
  const freeze = () =>
    datasets.partitions.freeze(
      Object.fromEntries(cases.map(([{ facts }, partition]) => [facts.family, partition])),
      'owner'
    )
  freeze()
  const store = new ReviewStore(datasets.db, datasets.vault, datasets.cases.projectKey)
  const runs = new ReviewRuns(
    datasets,
    store,
    ({ reviewId }) => reviewer ?? recordedReviewer(store.recordings(reviewId)),
    now,
    pick
  )
  const judge = (reviewId: string) =>
    judgeExperiment(datasets.experiments, store, store.get(reviewId))
  const behavior = (reviewId: string) =>
    judgeBehavior(datasets.experiments, store, store.get(reviewId))
  return {
    ...datasets,
    store,
    runs,
    judge,
    behavior,
    approve(plan: ReviewPlan): string {
      const reviewId = store.add(plan, [], 'owner')
      runs.approve(reviewId, store.get(reviewId).planDigest, 'owner')
      return reviewId
    },
    results: (reviewId: string) =>
      reviewResults(store.get(reviewId), judge(reviewId), behavior(reviewId)),
    /** Every finding that no rule could place turns out to be wrong. */
    rejectUndecided(reviewId: string): void {
      let { next } = nextUndecided(store.get(reviewId), judge(reviewId))
      while (next) {
        const ruling = { verdict: 'false-alarm' as const, note: 'It cannot happen.' }
        decideFinding(store, store.get(reviewId), judge(reviewId), next.groupId, ruling, 'owner')
        next = nextUndecided(store.get(reviewId), judge(reviewId)).next
      }
    }
  }
}
