import { z } from 'zod'
import type { CriterionStatus, RubricCriterion, RubricDefinition } from './rubric-assessment'

/** One assessor's raw answers in one order: `first`, `second` or `tie` by criterion ID. */
export type PairwiseAnswers = Record<string, unknown>
export const PairwisePreferenceSchema = z.enum([
  'candidate',
  'incumbent',
  'tie',
  'disagreement',
  'unknown'
])
export type PairwisePreference = z.infer<typeof PairwisePreferenceSchema>
export const PairwiseOutcomeSchema = z.enum([
  'candidate',
  'incumbent',
  'tie',
  'mixed',
  'inconclusive'
])
export type PairwiseOutcome = z.infer<typeof PairwiseOutcomeSchema>
export const PairwiseReasonSchema = z.enum([
  'requirements',
  'optional_preferences',
  'candidate_failed_requirements',
  'candidate_not_verified',
  'incumbent_failed_requirements',
  'incumbent_not_verified'
])
export type PairwiseResult = {
  result: PairwiseOutcome
  reason: z.infer<typeof PairwiseReasonSchema>
  criteria: { id: string; role: RubricCriterion['role']; preferred: PairwisePreference }[]
}

function readPreference(answers: PairwiseAnswers | null, id: string) {
  const value = answers !== null && Object.hasOwn(answers, id) ? answers[id] : null
  return value === 'first' || value === 'second' || value === 'tie' ? value : null
}

/** The same answer in both orders followed the position, not the work. */
function preferenceAcrossOrders(
  forward: ReturnType<typeof readPreference>,
  reversed: ReturnType<typeof readPreference>
): PairwisePreference {
  if (forward === null || reversed === null) {
    return 'unknown'
  }
  if (forward === 'tie' && reversed === 'tie') {
    return 'tie'
  }
  if (forward === 'first' && reversed === 'second') {
    return 'candidate'
  }
  return forward === 'second' && reversed === 'first' ? 'incumbent' : 'disagreement'
}

function tallyPreferences(preferences: readonly PairwisePreference[]): PairwiseOutcome {
  if (preferences.includes('unknown') || preferences.includes('disagreement')) {
    return 'inconclusive'
  }
  const candidate = preferences.includes('candidate')
  const incumbent = preferences.includes('incumbent')
  return candidate && incumbent
    ? 'mixed'
    : candidate
      ? 'candidate'
      : incumbent
        ? 'incumbent'
        : 'tie'
}

/**
 * Resolves a blinded comparison asked in both orders: `forward` saw the candidate first and
 * `reversed` saw it second. Each side's own rubric outcome comes before any preference.
 */
export function resolvePairwise(input: {
  rubric: RubricDefinition
  forward: PairwiseAnswers | null
  reversed: PairwiseAnswers | null
  candidateOutcome: CriterionStatus
  incumbentOutcome: CriterionStatus
}): PairwiseResult {
  const { candidateOutcome, incumbentOutcome } = input
  const criteria = input.rubric.criteria.map(({ id, role }) => ({
    id,
    role,
    preferred: preferenceAcrossOrders(
      readPreference(input.forward, id),
      readPreference(input.reversed, id)
    )
  }))
  if (candidateOutcome === 'fail') {
    // losing to an incumbent that isn't known to be better would read as a regression
    const result = incumbentOutcome === 'pass' ? 'incumbent' : 'inconclusive'
    return { result, reason: 'candidate_failed_requirements', criteria }
  }
  if (candidateOutcome === 'unknown') {
    return { result: 'inconclusive', reason: 'candidate_not_verified', criteria }
  }
  if (incumbentOutcome === 'fail') {
    return { result: 'candidate', reason: 'incumbent_failed_requirements', criteria }
  }
  if (incumbentOutcome === 'unknown') {
    return { result: 'inconclusive', reason: 'incumbent_not_verified', criteria }
  }
  const optional = criteria.filter(({ role }) => role === 'preference')
  const required = tallyPreferences(
    criteria.filter(({ role }) => role !== 'preference').map(({ preferred }) => preferred)
  )
  return required === 'tie' && optional.length > 0
    ? {
        result: tallyPreferences(optional.map(({ preferred }) => preferred)),
        reason: 'optional_preferences',
        criteria
      }
    : { result: required, reason: 'requirements', criteria }
}
