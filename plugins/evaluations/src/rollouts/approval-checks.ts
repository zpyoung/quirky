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
  type DecisionReason
} from '../evidence/evidence-records'
import {
  deploymentDigest,
  isAuthor,
  type Deployment,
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
  if (isAuthor(deployment, approval.actor)) {
    return 'approver_is_author'
  }
  if (evaluators.some((evaluator) => isSameActor(evaluator, approval.actor))) {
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
