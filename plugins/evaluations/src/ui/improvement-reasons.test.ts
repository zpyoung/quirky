import { expect, it } from 'vitest'
import { codesIn, codesWithoutText, sourceFiles } from './reason-codes.fixture'

/** An agent reads these codes in an answer of its own tools. The panel's drafts can't cause them. */
const ONLY_FOR_AGENTS = [
  'agent_not_verified',
  'change_kind_mismatch',
  'change_unbounded',
  'cohort_mismatch',
  'diff_mismatch',
  'draft_invalid',
  'empty_change',
  'evaluations_draft',
  'evaluations_feedback',
  'evaluations_findings',
  'evidence_unknown',
  'falsifier_missing',
  'invalid_argument',
  'objective_mismatch',
  'parent_mismatch',
  'protected_path_dropped',
  'request_malformed',
  'reviewer_is_proposer',
  'sample_missing',
  'sealed_evidence',
  'spend_limit_missing',
  'worker_claim'
]
/** Quirky writes the only plan that the panel starts, from the search itself, so it always fits. */
const ABOUT_PLANS = [
  'already_confirmed',
  'constraint_not_checked',
  'holdout_not_needed',
  'hypothesis_not_measured',
  'metric_mismatch',
  'nothing_to_repeat',
  'operation_repeated',
  'partition_mismatch',
  'plan_above_spend_limit',
  'plan_already_run',
  'plan_before_search',
  'plan_not_larger',
  'plan_repeated',
  'plan_unexpected',
  'plan_unknown',
  'protected_outcome_not_measured',
  'shortlist_above_limit',
  'shortlist_malformed',
  'shortlist_mismatch',
  'trial_not_inconclusive',
  'verdict_outstanding',
  'verdict_repeated'
]
/** Counted or saved without being shown, or broken promises between our own parts. */
const NOT_SHOWN = [
  'after_snapshot',
  'already_analyzed',
  'already_running',
  'analysis_unknown',
  'analysis_unplanned',
  'command_malformed',
  'conflicting_observation',
  'confounder_listed',
  'cursor_unknown',
  'decision_from_the_future',
  'duplicate_observation',
  'event_conflict',
  'harness_revision_changed',
  'input_revision_changed',
  'later_event',
  'measurement_changed',
  'metric_not_observed',
  'model_changed',
  'model_replaced',
  'no_patterns',
  'outside_window',
  'parent_unchanged',
  'proposal_id_taken',
  'run_not_found',
  'run_removed',
  'schedule_disabled',
  'scope_denied',
  'search_not_expired',
  'search_not_needed',
  'snapshot_before_window_end',
  'snapshot_of_other_project',
  'snapshot_outdated',
  'source_kept_apart',
  'tool_version_changed',
  'undated_signal',
  'window_already_analyzed',
  'window_empty',
  'window_still_open'
]

it('has a text in every language for each reason a person can see in Improvements', () => {
  const hidden = new Set([...ONLY_FOR_AGENTS, ...ABOUT_PLANS, ...NOT_SHOWN])
  const shown = codesIn(sourceFiles('proposals')).filter((code) => !hidden.has(code))
  expect(new Set(shown).size).toBeGreaterThan(50)
  expect(codesWithoutText(shown)).toEqual([])
})
