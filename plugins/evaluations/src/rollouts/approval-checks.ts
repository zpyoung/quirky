import { z } from 'zod'
import {
  actorSchema,
  cohortKey,
  configurationDigest,
  decisionReason,
  epochMsSchema,
  isSameActor,
  sha256Schema,
  tokenSchema,
  type Actor,
  type DecisionReason,
  type TaskCohort
} from '../evidence/evidence-records'
import {
  deploymentDigest,
  deploymentSchema,
  selectionStateSchema,
  type Deployment,
  type DeploymentPhase,
  type SelectionState
} from './deployment-record'

export const approvalSchema = z.strictObject({
  version: z.literal(1),
  id: tokenSchema,
  kind: z.enum(['review', 'owner']),
  phase: z.enum(['shadow', 'limited', 'promotion']),
  actor: actorSchema,
  decision: z.enum(['approved', 'rejected']),
  /** `deploymentDigest`, so any change to the deployment voids it. */
  subjectDigest: sha256Schema,
  grantedAt: epochMsSchema,
  expiresAt: epochMsSchema
})

export type Approval = z.infer<typeof approvalSchema>
export type ApprovalPhase = Approval['phase']

type ApprovalInput = {
  deployment: Deployment
  phase: ApprovalPhase
  approvals: readonly Approval[]
  /** Whoever qualified the candidate. */
  evaluators: readonly Actor[]
  /** An approval given earlier can't have seen the evidence it approves. */
  notBefore: number | null
  now: number
}

function approvalProblem(input: ApprovalInput, approval: Approval): string | null {
  const { deployment, evaluators, notBefore, now } = input
  if (approval.subjectDigest !== deploymentDigest(deployment)) {
    return 'approval_other_subject'
  }
  const isOneOf = (actors: readonly Actor[]): boolean =>
    actors.some((actor) => isSameActor(actor, approval.actor))
  if (isOneOf(deployment.authors)) {
    return 'approver_is_author'
  }
  if (isOneOf(evaluators)) {
    return 'approver_is_evaluator'
  }
  if (approval.kind === 'owner' && approval.actor.kind !== 'user') {
    return 'owner_is_not_a_user'
  }
  if (approval.grantedAt > now) {
    return 'approval_from_future'
  }
  if (approval.expiresAt <= now) {
    return 'approval_expired'
  }
  return notBefore !== null && approval.grantedAt < notBefore ? 'approval_before_evidence' : null
}

/** One person counts once, whatever number of approvals or roles they fill. */
export function grantProblems(input: ApprovalInput): DecisionReason[] {
  const { phase } = input
  const subjectDigest = deploymentDigest(input.deployment)
  const problems: DecisionReason[] = []
  const ofSubject = input.approvals.filter((entry) => entry.subjectDigest === subjectDigest)
  for (const { id, decision, actor } of ofSubject) {
    if (decision === 'rejected') {
      problems.push(decisionReason('approval_rejected', actor.id, [id]))
    }
  }
  const usable = (kind: Approval['kind']): Approval[] => {
    const offered = input.approvals.filter(
      (entry) => entry.kind === kind && entry.phase === phase && entry.decision === 'approved'
    )
    const refused = offered.map((entry) => ({
      entry,
      problem: approvalProblem(input, entry)
    }))
    const valid = refused.flatMap(({ entry, problem }) => (problem === null ? [entry] : []))
    if (valid.length === 0) {
      problems.push(
        decisionReason(`${kind}_approval_missing`, phase),
        ...refused.flatMap(({ entry, problem }) =>
          problem === null ? [] : [decisionReason(problem, entry.actor.id, [entry.id])]
        )
      )
    }
    return valid
  }
  const reviews = phase === 'shadow' ? null : usable('review')
  const owners = usable('owner')
  const isIndependent =
    reviews === null ||
    reviews.length === 0 ||
    owners.length === 0 ||
    reviews.some((review) => owners.some((owner) => !isSameActor(review.actor, owner.actor)))
  if (!isIndependent) {
    const ids = [...(reviews ?? []), ...owners].map(({ id }) => id)
    problems.push(decisionReason('review_not_independent', phase, ids))
  }
  return problems
}

/** The approvals a decision may rest on, for its record. */
export function usableApprovalIds(input: ApprovalInput): string[] {
  return input.approvals
    .filter(
      (entry) =>
        entry.phase === input.phase &&
        entry.decision === 'approved' &&
        approvalProblem(input, entry) === null
    )
    .map(({ id }) => id)
}

function capabilityProblems({ candidate, parent }: Deployment): DecisionReason[] {
  return candidate.capabilities
    .filter((capability) => !parent.capabilities.includes(capability))
    .map((capability) => decisionReason('capability_added', capability))
}

/** The selection must still be the one the candidate was derived from. */
export function parentProblems(
  deployment: Deployment,
  selection: SelectionState
): DecisionReason[] {
  const active = configurationDigest(selection.active)
  return [
    ...(selection.cohortKey === cohortKey(deployment.cohort)
      ? []
      : [decisionReason('selection_other_cohort', selection.cohortKey)]),
    ...(active === deployment.parent.digest ? [] : [decisionReason('parent_changed', active)])
  ]
}

export function approvalProblems(
  input: ApprovalInput & { selection: SelectionState }
): DecisionReason[] {
  const { deployment, phase, selection } = input
  const trial = selection.trialDeploymentId
  return [
    ...parentProblems(deployment, selection),
    ...(phase !== 'shadow' && trial !== null && trial !== deployment.id
      ? [decisionReason('cohort_occupied', trial)]
      : []),
    ...capabilityProblems(deployment),
    ...grantProblems(input)
  ]
}

export type ExposureDecision =
  | { allowed: true; reasons: DecisionReason[] }
  | { allowed: false; fallback: 'observe'; reasons: DecisionReason[] }

/**
 * Whether an approved candidate may act now. The run's own assignment decides which arm it is in.
 * Records are read as received, so an unreachable store refuses instead of throwing.
 */
export function assessExposure(input: {
  /** Kept where it can be read without the store. Null is unreadable, which also refuses. */
  killSwitch: boolean | null
  /** Null is unreadable, which also refuses. */
  projectOptedOut: boolean | null
  deployment: unknown
  phase: DeploymentPhase | null
  approvals: unknown
  evaluators: unknown
  /** `evidenceAt` of the deployment's state. */
  evidenceAt: unknown
  /** `promotedAt` of the deployment's state. */
  promotedAt: unknown
  selection: unknown
  /** Digest in use now. Null is unknown, which also refuses. */
  providers: string | null
  cohort: TaskCohort | null
  now: number
}): ExposureDecision {
  const refuse = (...reasons: DecisionReason[]): ExposureDecision => ({
    allowed: false,
    fallback: 'observe',
    reasons
  })
  if (input.killSwitch !== false) {
    return refuse(decisionReason(input.killSwitch ? 'kill_switch' : 'kill_switch_unknown'))
  }
  if (input.projectOptedOut !== false) {
    return refuse(
      decisionReason(input.projectOptedOut ? 'project_opted_out' : 'project_opt_out_unknown')
    )
  }
  const deployment = deploymentSchema.safeParse(input.deployment)
  const approvals = z.array(approvalSchema).safeParse(input.approvals)
  const evaluators = z.array(actorSchema).min(1).safeParse(input.evaluators)
  const selection = selectionStateSchema.safeParse(input.selection)
  const evidenceAt = epochMsSchema.safeParse(input.evidenceAt)
  const { phase, providers, cohort, now } = input
  const isPromoted = phase === 'promoted'
  // a promotion outlasts the approvals it was recorded under; a trial needs them the whole time
  const approvedAt = epochMsSchema.safeParse(isPromoted ? input.promotedAt : now)
  if (
    !deployment.success ||
    !approvals.success ||
    !evaluators.success ||
    !selection.success ||
    !evidenceAt.success ||
    !approvedAt.success
  ) {
    const records = { deployment, approvals, evaluators, selection, evidenceAt, approvedAt }
    return refuse(
      ...Object.entries(records).flatMap(([name, { success }]) =>
        success ? [] : [decisionReason('record_unreadable', name)]
      )
    )
  }
  if (phase !== 'limited' && phase !== 'promoted') {
    return refuse(decisionReason('deployment_not_live', phase))
  }
  const record = deployment.data
  const { active, trialDeploymentId } = selection.data
  const key = cohort && cohortKey(cohort)
  const isSelected = isPromoted
    ? configurationDigest(active) === configurationDigest(record.candidate.configuration) &&
      selection.data.cohortKey === cohortKey(record.cohort)
    : trialDeploymentId === record.id
  const grants: ApprovalInput = {
    deployment: record,
    phase: isPromoted ? 'promotion' : 'limited',
    approvals: approvals.data,
    evaluators: evaluators.data,
    notBefore: evidenceAt.data,
    now: approvedAt.data
  }
  const reasons = [
    ...(isSelected ? [] : [decisionReason('candidate_not_selected', trialDeploymentId)]),
    ...(isPromoted ? [] : parentProblems(record, selection.data)),
    ...(key !== null && key === cohortKey(record.cohort)
      ? []
      : [decisionReason(key === null ? 'cohort_unknown' : 'cohort_mismatch', key)]),
    ...(isPromoted || now < record.exposure.endsAt ? [] : [decisionReason('exposure_ended')]),
    ...(providers === record.stopRules.providers
      ? []
      : [decisionReason(providers === null ? 'provider_unknown' : 'provider_drift', providers)]),
    ...capabilityProblems(record),
    ...grantProblems(grants)
  ]
  return reasons.length > 0
    ? refuse(...reasons)
    : {
        allowed: true,
        reasons: [decisionReason('approved_for_cohort', record.id, usableApprovalIds(grants))]
      }
}
