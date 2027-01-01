import { expect, it } from 'vitest'
import { codesIn, codesWithoutText, sourceFiles } from './reason-codes.fixture'

/** Broken promises between our own parts, what only a stored request keeps, and host answers we only compare. */
const INTERNAL = new Set([
  'attempt_already_scored',
  'attempt_conflict',
  'attempt_malformed',
  'attempt_mismatch',
  'attempt_unknown',
  'attempts_above_comparison_limit',
  'attempts_not_sent',
  'baseline_artifact_mismatch',
  'baseline_mismatch',
  'baseline_score_malformed',
  'budget_unreadable',
  'check_expired',
  'development_cases_mismatch',
  'draft_already_sent',
  'draft_conflict',
  'draft_not_expected',
  'draft_not_scored',
  'draft_unreadable',
  'environment_mismatch',
  'evaluator_is_worker',
  'event_malformed',
  'evidence_incomplete',
  'evidence_not_development',
  'evidence_not_independent',
  'hard_limit_needs_enforced_bounds',
  'late_draft_waits',
  'lease_expired',
  'lease_not_expired',
  'measurement_evidence_unlisted',
  'nature_differs_from_baseline',
  'not_found',
  'objective_changed',
  'objective_malformed',
  'opening_malformed',
  'parallel_needs_justification',
  'parallel_search_unavailable',
  'parent_is_not_baseline',
  'plan_outdated',
  'policy_malformed',
  'result_after_freeze',
  'scope_denied',
  'score_conflict',
  'score_malformed',
  'score_not_expected',
  'score_unreadable',
  'scoring_mismatch',
  'scratch_space_reused',
  'search_not_read',
  'search_not_stopped',
  'search_plan_changed',
  'search_target_metric_unknown',
  'search_unknown',
  'shortlist_already_frozen',
  'stretch_target_out_of_range',
  'unit_mismatch',
  'unknown_action',
  'value_out_of_range',
  'worker_is_evaluator',
  'worker_session_reused'
])

it('has a text in every language for each reason that a search shows', () => {
  const files = sourceFiles('search').filter((path) => !path.includes('frontier'))
  const shown = [...codesIn(files), 'cancelled'].filter((code) => !INTERNAL.has(code))
  expect(new Set(shown).size).toBeGreaterThan(30)
  expect(codesWithoutText(shown)).toEqual([])
})
