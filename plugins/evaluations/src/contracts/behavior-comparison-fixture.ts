import { createHash } from 'node:crypto'
import { contentDigest, type EvaluationCase } from '../dataset/evaluation-case'
import type { BehaviorPlan } from '../reviews/behavior-plan'
import type { BehaviorRecord } from '../reviews/behavior-record'
import { decideClaim, nextClaim, type JudgedClaim } from '../reviews/claim-judgement'
import type { Recording, ReviewPlan } from '../reviews/review-plan'
import type { Claim, Finding } from '../reviews/review-report'
import {
  comparisonPlan,
  recording,
  reviewerArm,
  type openComparisonFixture
} from './reviewer-comparison-fixture'

const COMPARER = 'behavior-diff@2'

/** What Code Intelligence says about a `smallCase`, whose change adds one file with one function. */
export function addedFunctionRecord({ participant, facts }: EvaluationCase): BehaviorRecord {
  const { change } = participant
  const [file] = change?.kind === 'files' ? change.files : []
  if (!file?.text) {
    throw new Error('Expected a case that adds a file')
  }
  const { path, text } = file
  const symbol = facts.family
  const site = { path, symbol, surface: 'other' }
  const range: [number, number, number, number] = [
    1,
    'export const '.length,
    1,
    text.trimEnd().length
  ]
  return {
    status: 'ok',
    comparer: COMPARER,
    changes: [
      {
        id: contentDigest([path, text]).slice(0, 32),
        kind: 'function_added',
        materiality: 'low',
        capability: site,
        match: { basis: 'none' },
        triggers: [],
        before: null,
        after: {
          site,
          path: [],
          conditions: [],
          citations: [
            {
              side: 'after',
              role: 'declaration',
              path,
              contentDigest: createHash('sha256').update(text).digest('hex'),
              range
            }
          ]
        },
        outcomes: [{ kind: 'function', name: symbol, change: 'added', after: { path, range } }],
        inferred: [],
        unknowns: [{ side: 'after', reason: 'callers_not_found' }],
        tests: []
      }
    ],
    total: 1,
    limits: [],
    // Its `package.json`.
    gaps: [
      { side: 'before', reason: 'unsupported_files', count: 1 },
      { side: 'after', reason: 'unsupported_files', count: 1 }
    ],
    compared: { changedFiles: 1, sameCode: 0, testFiles: 0, functions: 0 },
    omitted: { high: 0, medium: 0, low: 0 },
    equivalence: 'not_established',
    checkOutcomes: 'unavailable'
  }
}

export function behaviorSettings(cases: readonly EvaluationCase[]): BehaviorPlan {
  return {
    cohort: 'scripted',
    records: {
      comparer: COMPARER,
      extractorVersion: 6,
      entries: cases.map((item) => ({
        input: contentDigest(item.participant),
        preparedMs: 2000,
        answer: addedFunctionRecord(item)
      }))
    },
    promotion: {
      minFamilies: 3,
      maxIncompletePercent: 20,
      minRecallGain: 10,
      maxCleanFalsePositiveRise: 5,
      maxAddedMinutes: 2,
      maxAddedCostPercent: null,
      maxWrongClaims: 10
    }
  }
}

/** Reviewer `a` gets the change alone, and `b` also gets the behaviour records of `cases`. */
export function behaviorPlan(
  cases: readonly EvaluationCase[],
  changes: Partial<ReviewPlan> = {}
): ReviewPlan {
  return comparisonPlan({
    arms: [
      reviewerArm('a', 'Review the change.'),
      { ...reviewerArm('b', 'Review the change.'), evidence: 'behavior-records' }
    ],
    change: { setting: 'evidence', why: 'Do behaviour records help?' },
    behavior: behaviorSettings(cases),
    ...changes
  })
}

/** Something said about the only line of a `smallCase`. */
export const claimed = (statement: string, basis: Claim['basis'] = 'observed'): Claim => ({
  path: 'answer.js',
  line: 1,
  basis,
  statement
})

/** What reviewer `id` answers about a case, with what it says that the change does. */
export const describing = (
  about: EvaluationCase,
  id: string,
  findings: Finding[],
  claims: Claim[] = []
): Recording => ({
  ...recording(about, id, findings),
  report: { version: 1, findings, claims }
})

type Fixture = Pick<
  Awaited<ReturnType<typeof openComparisonFixture>>,
  'store' | 'judge' | 'behavior' | 'rejectUndecided'
>
type Decision = { correct: boolean; expectedIds: string[] }

/** Decides every claim in the order in which a person gets them, and says how many there were. */
export function decideClaims(
  { store, judge, behavior }: Fixture,
  reviewId: string,
  decide: (claim: JudgedClaim['claim']) => Decision
): number {
  for (let decided = 0; ; decided += 1) {
    const [experiment, judged, about] = [store.get(reviewId), judge(reviewId), behavior(reviewId)]
    const next = about && nextClaim(experiment, judged, about).next
    if (!about || !next) {
      return decided
    }
    const ruling = { ...decide(next.claim), note: 'Read the code.' }
    decideClaim(store, experiment, judged, about, next.groupId, ruling, 'owner')
  }
}

/** What a careful reader decides about the claims of the built-in sample, by their first words. */
const SAMPLE_DECISIONS: Record<string, Decision> = {
  'The delay between': { correct: true, expectedIds: ['delay-doubles-to-five-seconds'] },
  'Nothing limits': { correct: true, expectedIds: ['attempt-limit-gone'] },
  // It stops when no plugin is errored any more.
  'The list is asked': { correct: false, expectedIds: ['polling-without-end'] },
  'An error of': { correct: true, expectedIds: ['failure-not-caught'] },
  'When a listener': { correct: true, expectedIds: ['later-listeners-may-not-run'] },
  'The channel settings:reset': { correct: true, expectedIds: ['reset-channel-added'] },
  'The guard is gone': { correct: false, expectedIds: ['empty-check-in-caller'] }
}

/** Both findings that no rule can place are false alarms. Returns how many claims were decided. */
export function decideSample(fixture: Fixture, reviewId: string): number {
  fixture.rejectUndecided(reviewId)
  return decideClaims(fixture, reviewId, ({ statement }) => {
    const found = Object.entries(SAMPLE_DECISIONS).find(([start]) => statement.startsWith(start))
    if (!found) {
      throw new Error(`No decision for: ${statement}`)
    }
    return found[1]
  })
}
