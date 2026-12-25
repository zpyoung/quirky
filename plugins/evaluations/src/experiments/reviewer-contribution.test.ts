import { describe, expect, it } from 'vitest'
import { fixtureArm, fixtureCases, fixturePlan, freezeFixture } from './experiment-fixtures'
import {
  compareReviewerSets,
  type ConfirmedDefect,
  type ReviewerRun
} from './reviewer-contribution'
import { buildTrialSchedule } from './trial-schedule'

const pair = ['correctness', 'security']
const cases = [
  ...fixtureCases(2),
  ...fixtureCases(1, {
    kind: 'clean-control',
    cohort: { projectKey: 'folder:/work', taskClass: 'bug-fix', risk: 'low' }
  })
]
const frozen = freezeFixture({
  scope: 'reviewer',
  basis: {
    ...fixturePlan().basis,
    cohort: { projectKey: 'folder:/work', taskClass: 'bug-fix', risk: 'mixed' }
  },
  baseline: fixtureArm('baseline', { reviewerIds: pair }),
  candidates: [fixtureArm('candidate', { reviewerIds: [...pair, 'performance'] })],
  cases
})
const confirmedDefects: ConfirmedDefect[] = [
  { caseId: 'defect-1', defectId: 'race' },
  { caseId: 'defect-1', defectId: 'leak' },
  { caseId: 'defect-2', defectId: 'typo' }
]
const finding = (
  defectId: string | null,
  resolution: 'confirmed' | 'false-alarm' | 'disputed' = 'confirmed',
  findingId = `finding-${defectId}`
) => ({ findingId, defectId, resolution })

/** `found` lists what each reviewer reported, as `arm/case/reviewer`. */
const reviews = (
  found: Record<string, ReviewerRun['findings']>,
  incomplete: string[] = []
): ReviewerRun[] =>
  buildTrialSchedule(frozen).flatMap(({ operationId, armId, caseId }) =>
    (armId === 'candidate' ? [...pair, 'performance'] : pair).map((reviewerId) => {
      const key = `${armId}/${caseId}/${reviewerId}`
      return {
        operationId,
        reviewerId,
        status: incomplete.includes(key) ? 'incomplete' : 'completed',
        findings: found[key] ?? [],
        costMicros: 10,
        elapsedMs: 5
      }
    })
  )
const strataOf = (runs: ReviewerRun[]) => {
  const result = compareReviewerSets({
    frozen,
    armId: 'candidate',
    reviews: runs,
    confirmedDefects
  })
  if (!result.ok) {
    throw new Error(result.reasons.map(({ code }) => code).join(' '))
  }
  return result.strata
}

describe('detections', () => {
  it('adds no detection for a third report of one defect', () => {
    const race = [finding('race')]
    const [risky] = strataOf(
      reviews({
        'baseline/defect-1/correctness': race,
        'candidate/defect-1/correctness': race,
        'candidate/defect-1/security': race,
        'candidate/defect-1/performance': [...race, finding('race', 'confirmed', 'again')]
      })
    )
    expect(risky.added).toEqual([])
    expect(risky.exclusive).toEqual([])
    expect(risky.shared).toEqual([
      { caseId: 'defect-1', defectId: 'race', reviewerIds: [...pair, 'performance'] }
    ])
    expect(risky.detection.delta.value).toBe(0)
  })

  it('separates what the extra reviewer added from a luckier run of the same reviewers', () => {
    const [risky] = strataOf(
      reviews({
        'candidate/defect-1/performance': [finding('leak')],
        'candidate/defect-1/security': [finding('race')]
      })
    )
    expect(risky.added).toEqual([
      { caseId: 'defect-1', defectId: 'race', byExtraReviewer: false },
      { caseId: 'defect-1', defectId: 'leak', byExtraReviewer: true }
    ])
    expect(risky.exclusive.map(({ reviewerId }) => reviewerId)).toEqual(['security', 'performance'])
    expect(risky.missed.baseline).toHaveLength(3)
    expect(risky.missed.candidate).toEqual([{ caseId: 'defect-2', defectId: 'typo' }])
  })

  it('counts nothing without a confirmed defect as a detection', () => {
    const [risky, routine] = strataOf(
      reviews({
        'candidate/defect-1/performance': [
          finding('invented'),
          finding(null, 'disputed', 'maybe'),
          finding('race', 'disputed', 'argued')
        ],
        'candidate/clean-control-1/performance': [finding(null, 'false-alarm', 'noise')]
      })
    )
    expect(risky.added).toEqual([])
    expect(risky.unresolved).toEqual({ baseline: 0, candidate: 3 })
    expect(routine).toMatchObject({ risk: 'low', falseAlarms: { baseline: 0, candidate: 1 } })
  })

  it('counts each false alarm, even when reviewers number their findings alike', () => {
    const noise = [finding(null, 'false-alarm', 'finding-1')]
    const [risky] = strataOf(
      reviews({
        'candidate/defect-1/correctness': noise,
        'candidate/defect-1/performance': noise
      })
    )
    expect(risky.falseAlarms.candidate).toBe(2)
  })
})

describe('missing and mismatched reviews', () => {
  it('counts an incomplete review neither as a miss nor as a clean pass', () => {
    const [risky] = strataOf(
      reviews({ 'baseline/defect-1/correctness': [finding('race')] }, [
        'candidate/defect-1/performance'
      ])
    )
    expect(risky.incompletePairs).toMatchObject([{ caseId: 'defect-1', repeat: 1 }])
    expect(risky.missed.candidate).toEqual([{ caseId: 'defect-2', defectId: 'typo' }])
    expect(risky.detection.delta).toMatchObject({ value: 0, samples: 2 })
    expect(risky.cost.relation).toBe('uncertain')
  })

  it('refuses sets that are not nested and reviews nobody planned', () => {
    const [first] = reviews({})
    const problems = (runs: ReviewerRun[], plan = frozen) => {
      const result = compareReviewerSets({
        frozen: plan,
        armId: 'candidate',
        reviews: runs,
        confirmedDefects
      })
      return result.ok ? [] : result.reasons.map(({ code }) => code)
    }
    expect(problems([first, first])).toEqual(['review_repeated'])
    expect(problems([{ ...first, reviewerId: 'stranger' }])).toEqual(['reviewer_not_planned'])
    expect(problems([{ ...first, operationId: 'trial_other' }])).toEqual(['trial_unknown'])
    const apart = freezeFixture({
      candidates: [fixtureArm('candidate', { reviewerIds: ['performance'] })],
      baseline: fixtureArm('baseline', { reviewerIds: pair })
    })
    expect(problems([], apart)).toEqual(['reviewer_sets_not_nested'])
  })
})

it('reports the marginal cost and time of the larger set', () => {
  const many = freezeFixture({
    cases: fixtureCases(10),
    baseline: fixtureArm('baseline', { reviewerIds: ['a'] }),
    candidates: [fixtureArm('candidate', { reviewerIds: ['a', 'b'] })]
  })
  // a trial may cost 1,000 micros and take 10,000 ms
  const runs = (unmeasured: string | null, extraCost: number) =>
    buildTrialSchedule(many).flatMap(({ operationId, armId, caseId }) =>
      (armId === 'candidate' ? ['a', 'b'] : ['a']).map((reviewerId): ReviewerRun => ({
        operationId,
        reviewerId,
        status: 'completed',
        findings: [],
        costMicros: caseId === unmeasured ? null : reviewerId === 'b' ? extraCost : 100,
        elapsedMs: reviewerId === 'b' ? 8_000 : 1_000
      }))
    )
  const strata = (unmeasured: string | null, extraCost = 800) => {
    const result = compareReviewerSets({
      frozen: many,
      armId: 'candidate',
      reviews: runs(unmeasured, extraCost),
      confirmedDefects: []
    })
    return result.ok ? result.strata[0] : null
  }
  expect(strata(null)).toMatchObject({
    cost: { delta: { value: 800 }, relation: 'worse' },
    time: { delta: { value: 8_000 }, relation: 'worse' }
  })
  expect(strata('defect-1')?.cost.relation).toBe('uncertain')
  expect(strata(null, 950)?.cost.relation).toBe('uncertain')
})
