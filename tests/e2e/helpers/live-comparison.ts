import { sampleComparison } from '../../../plugins/evaluations/src/seeds/sample-comparison'

/** The sample's two reviewers, asked for real. */
export const livePlan = (changes: Record<string, unknown> = {}) => ({
  ...sampleComparison,
  name: 'Real reviewers',
  arms: sampleComparison.arms.map((arm) => ({
    ...arm,
    agent: 'claude',
    model: 'a-model',
    effort: 'high',
    tools: ['Read', 'Grep', 'Glob']
  })),
  repeats: 1,
  budget: {
    maxReviews: 24,
    minutesPerReview: 10,
    maxSpend: { currency: 'USD', micros: '24000000' }
  },
  runner: { kind: 'sessions' },
  ...changes
})

/** Only in the prompt of the second reviewer, and only in the change that holds the defect. */
export const ASYNC_REVIEWER = 'asynchronous'
export const FAULTY_CHANGE = 'latest.stages[latest.position] !== stage'

/** The known defect of the built-in case, as a reviewer would report it. */
export const STALE_FINDING = {
  path: 'src/stage-gate.js',
  line: 13,
  severity: 'high',
  expected: 'A late result counts only for the run it was started for.',
  observed: 'Only the stage ID is compared, so a late result moves a replacement run on.',
  reproduction: null,
  evidence: [{ path: 'src/stage-gate.js', line: 13 }]
}
