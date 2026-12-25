import { createHash } from 'node:crypto'
import { contentDigest, type EvaluationCase } from '../dataset/evaluation-case'
import type { BehaviorPlan } from '../reviews/behavior-plan'
import type { BehaviorRecord } from '../reviews/behavior-record'
import type { ReviewPlan } from '../reviews/review-plan'
import { comparisonPlan, reviewerArm } from './reviewer-comparison-fixture'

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
