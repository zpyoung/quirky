import type { CheckApplicability } from '../../packages/plugin-sdk/check-results'
import type { ComparisonConstraint } from '../../packages/plugin-sdk/objective-comparison'
import type { RepoKind } from '../repo-types'
import { constraintEvidence, type EvidenceGroup } from './adaptive-evidence-groups'
import type { HardConstraint } from './adaptive-objective'
import { PROTECTED_PATHS_UNVERIFIED } from './loop-progress'
import type { CheckOutcome, IterationRecord, LoopConfig } from './loop-types'

export const LOOP_CHECK_CONSTRAINT = 'check'
export const LOOP_PROTECTED_PATHS_CONSTRAINT = 'protected-paths'
/** Keeps an adaptive constraint, which the user names, from taking one of the ids above. */
export const LOOP_ADAPTIVE_CONSTRAINT_PREFIX = 'adaptive:'

function checkConstraint(check: CheckOutcome | null): ComparisonConstraint {
  const id = LOOP_CHECK_CONSTRAINT
  // an `on-claim` check that no claim started has no outcome, which is not a pass
  if (!check?.ran) {
    return { id, status: 'unknown', reason: 'check_not_run' }
  }
  if (check.pass) {
    return { id, status: 'passed', reason: null }
  }
  return {
    id,
    status: 'failed',
    reason: check.timedOut
      ? 'check_timed_out'
      : check.exitCode === null
        ? 'check_failed'
        : `exit_code:${check.exitCode}`
  }
}

function protectedPathsConstraint(
  workspaceKind: RepoKind,
  { diff, protectedPathHits }: Pick<IterationRecord, 'diff' | 'protectedPathHits'>
): ComparisonConstraint {
  const id = LOOP_PROTECTED_PATHS_CONSTRAINT
  // folders have no tree snapshot, so their empty hit list means nobody looked
  if (workspaceKind === 'folder') {
    return { id, status: 'unknown', reason: 'folder_changes_unmeasured' }
  }
  // the hits can be unverified beside a diff, when a crashed attempt before it went unmeasured
  if (diff === null || protectedPathHits.includes(PROTECTED_PATHS_UNVERIFIED)) {
    return { id, status: 'unknown', reason: 'changes_unmeasured' }
  }
  return protectedPathHits.length > 0
    ? { id, status: 'failed', reason: 'protected_path_changed' }
    : { id, status: 'passed', reason: null }
}

function adaptiveConstraint(
  constraint: HardConstraint,
  group: EvidenceGroup | null
): ComparisonConstraint {
  const id = `${LOOP_ADAPTIVE_CONSTRAINT_PREFIX}${constraint.id}`
  const status = group ? constraintEvidence(group, constraint).status : 'unobserved'
  return status === 'passed'
    ? { id, status, reason: null }
    : { id, status: status === 'failed' ? status : 'unknown', reason: `constraint_${status}` }
}

/** One row for each hard constraint the loop configures, including those with no evidence. */
export function loopConstraints(input: {
  config: Pick<LoopConfig, 'done' | 'protectedPaths' | 'adaptive'>
  workspaceKind: RepoKind
  evidence: Pick<IterationRecord, 'check' | 'diff' | 'protectedPathHits'>
  /** What was observed after the same iteration; null when nothing was. */
  adaptiveEvidence: EvidenceGroup | null
}): ComparisonConstraint[] {
  const { config, workspaceKind, evidence, adaptiveEvidence } = input
  return [
    ...(config.done.check ? [checkConstraint(evidence.check)] : []),
    ...(config.protectedPaths?.length ? [protectedPathsConstraint(workspaceKind, evidence)] : []),
    ...(config.adaptive?.constraints ?? []).map((constraint) =>
      adaptiveConstraint(constraint, adaptiveEvidence)
    )
  ]
}

/** A shared check result as a constraint. Only a failure about the current inputs is a failure. */
export function checkResultConstraint(
  id: string,
  { applicability, reasons }: CheckApplicability
): ComparisonConstraint {
  if (applicability === 'applies') {
    return { id, status: 'passed', reason: null }
  }
  // the status comes first; what follows is the producer's own text, which could say anything
  const hasFailed = applicability === 'not-certifying' && reasons[0] === 'status_failed'
  return { id, status: hasFailed ? 'failed' : 'unknown', reason: reasons[0] ?? applicability }
}
