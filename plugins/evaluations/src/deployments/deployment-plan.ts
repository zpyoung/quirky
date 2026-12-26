import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  actorSchema,
  candidateRefSchema,
  configurationDigest,
  decisionReason,
  epochMsSchema,
  isSameActor,
  revisionRefSchema,
  sha256Schema,
  tokenSchema,
  type DecisionReason
} from '../evidence/evidence-records'

const text = (max: number) => z.string().trim().min(1).max(max)
const positive = z.number().int().positive()

/** The file a maintainer approves. Nothing in it may change once the deployment is open. */
export const deploymentPlanFileSchema = z.strictObject({
  format: z.literal('quirky.deployment-plan'),
  version: z.literal(1),
  deploymentId: tokenSchema,
  name: text(200),
  author: actorSchema,
  candidate: candidateRefSchema,
  /** The selection in use now. Rollback returns to it, with its context policy. */
  prior: candidateRefSchema,
  /** The exact scoring whose verdict may qualify the candidate. */
  scoring: revisionRefSchema,
  /**
   * Set when the candidate came out of a search. Its shortlist is frozen, and only an untouched
   * holdout may qualify it. Null for a change proposed directly.
   */
  shortlistDigest: sha256Schema.nullable(),
  reviewer: z.strictObject({
    actor: actorSchema,
    decisionId: tokenSchema,
    decidedAt: epochMsSchema,
    expiresAt: epochMsSchema
  }),
  budget: z.strictObject({
    currency: z.literal('USD'),
    costMicros: positive,
    activeMs: positive
  }),
  /** Independent units the qualifying verdict must cover. */
  minimumUnits: positive,
  /** How long a limited live trial is watched before its result may be read as settled. */
  observationWindowMs: positive,
  /** Share of new units the candidate may take in a live trial, 1 to 100. */
  liveTrialPercent: z.number().int().min(1).max(100),
  /** Constraints whose failure stops new assignments at once. */
  criticalConstraints: z.array(tokenSchema).max(32)
})

export type DeploymentPlanFile = z.infer<typeof deploymentPlanFileSchema>

export type DeploymentPlan = DeploymentPlanFile & {
  candidateDigest: string
  priorDigest: string
}

export type FrozenDeployment = { plan: DeploymentPlan; digest: string }
type FreezeResult =
  | { ok: true; frozen: FrozenDeployment }
  | { ok: false; reasons: DecisionReason[] }

const when = (isProblem: boolean, code: string, subject: string | null = null): DecisionReason[] =>
  isProblem ? [decisionReason(code, subject)] : []

function planProblems(plan: DeploymentPlanFile): DecisionReason[] {
  const { author, candidate, prior, reviewer } = plan
  const candidateDigest = configurationDigest(candidate.configuration)
  const priorDigest = configurationDigest(prior.configuration)
  const expanded = candidate.capabilities.filter(
    (capability) => !prior.capabilities.includes(capability)
  )
  return [
    ...when(isSameActor(reviewer.actor, author), 'deployment_self_approved', reviewer.decisionId),
    ...when(
      reviewer.expiresAt <= reviewer.decidedAt,
      'deployment_approval_expired',
      reviewer.decisionId
    ),
    ...when(candidate.parentDigest !== priorDigest, 'deployment_parent_changed', candidate.id),
    ...when(candidateDigest === priorDigest, 'deployment_no_change', candidate.id),
    ...expanded.map((capability) => decisionReason('deployment_capability_expanded', capability))
  ]
}

/**
 * Freezes a deployment plan file. The candidate stays inactive: freezing records what may be
 * shadowed and rolled back to, and changes no live selection.
 */
export function freezeDeploymentPlan(draft: unknown): FreezeResult {
  const parsed = deploymentPlanFileSchema.safeParse(draft)
  if (!parsed.success) {
    const paths = [...new Set(parsed.error.issues.map(({ path }) => path.join('.')))]
    return {
      ok: false,
      reasons: paths.map((path) => decisionReason('plan_malformed', path))
    }
  }
  const reasons = planProblems(parsed.data)
  if (reasons.length > 0) {
    return { ok: false, reasons }
  }
  const plan: DeploymentPlan = {
    ...parsed.data,
    candidateDigest: configurationDigest(parsed.data.candidate.configuration),
    priorDigest: configurationDigest(parsed.data.prior.configuration)
  }
  return { ok: true, frozen: { plan, digest: canonicalDigest('deployment-plan', plan) } }
}

/** A plan that no longer matches its digest is a different deployment. */
export function reopenDeploymentPlan(
  plan: unknown,
  digest: string
): Extract<FreezeResult, { ok: true }> | { ok: false; reasons: DecisionReason[] } {
  const result = freezeDeploymentPlan(plan)
  return result.ok && result.frozen.digest !== digest
    ? {
        ok: false,
        reasons: [decisionReason('deployment_changed', result.frozen.plan.deploymentId)]
      }
    : result
}
