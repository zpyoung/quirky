import type { ObjectiveReviewRole, ObjectiveRevisionProjection } from './detail-types'

function effectivePlanIdentity(revision: ObjectiveRevisionProjection): string {
  return `${revision.id}:${revision.digest}`
}

export function objectiveReviewDispatchEvidenceKey(
  revision: ObjectiveRevisionProjection,
  contentIdentity: string
): string {
  return `${effectivePlanIdentity(revision)}:review:${contentIdentity}`
}

export function objectiveJudgmentReviewEvidenceKey(
  revision: ObjectiveRevisionProjection,
  sourceEvidenceKey: string,
  sourceContentIdentity: string
): string {
  return `${effectivePlanIdentity(revision)}:${sourceEvidenceKey}:judgment-review:${sourceContentIdentity}`
}

export function objectiveRequirementReviewEvidenceKey(
  revision: ObjectiveRevisionProjection,
  approvedRevision: number,
  contentIdentity: string,
  ordinal: number
): string {
  return `${effectivePlanIdentity(revision)}:requirements:${approvedRevision}:${contentIdentity}#${ordinal}`
}

/** False once the plan was amended, which also drops the verdicts given on it before. */
export function isRequirementReviewOfCurrentPlan(
  revision: ObjectiveRevisionProjection,
  evidenceKey: string
): boolean {
  return evidenceKey.startsWith(`${effectivePlanIdentity(revision)}:requirements:`)
}

export function objectiveVerdictIngestionEvidenceKey(
  revision: ObjectiveRevisionProjection,
  role: ObjectiveReviewRole,
  dispatchId: string,
  reviewedContentIdentity: string
): string {
  return `${effectivePlanIdentity(revision)}:${role}:ingest:${dispatchId}:${reviewedContentIdentity}`
}
