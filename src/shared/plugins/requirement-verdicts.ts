import { z } from 'zod'
import { RequirementCoverageStateSchema } from '../fork-heimdall-objective/requirement-contract'
import { REQUIREMENTS_MAX } from '../fork-heimdall-objective/requirement-id'
import {
  RequirementApplicabilitySchema,
  RequirementVerdictSchema
} from '../fork-heimdall-objective/requirement-verification'
import {
  approvalFields,
  objectiveId,
  requirementDigest,
  requirementId,
  requirementsUnavailable
} from './approved-requirements'
import { snapshotWorkspaceId } from './execution-snapshots'
import { projectScope } from './project-catalog'

export const REQUIREMENT_VERDICT_LIMITS = {
  /** A command has 30 seconds, and the plugin still has to join the answer with the code. */
  readMs: 12_000,
  reasons: 8,
  earlier: 10
} as const

/** The verifier's codes are part of the contract. Free text never is. */
export const VERDICT_REASON = /^[a-z][a-z0-9_]{0,63}$/

const atMs = z.number().int().nonnegative()
const digest = requirementDigest.nullable()

export const requirementVerdictsParams = z.strictObject({
  projectKey: projectScope,
  objectiveId,
  requirementId: requirementId.optional()
})
const requirementVerdict = z.strictObject({
  id: requirementId,
  digest: requirementDigest,
  required: z.boolean(),
  /** Null while no plan is active. */
  planned: RequirementCoverageStateSchema.nullable(),
  verdict: RequirementVerdictSchema,
  recorded: RequirementVerdictSchema.nullable(),
  late: z.boolean(),
  applicability: RequirementApplicabilitySchema,
  reasons: z.array(z.string().regex(VERDICT_REASON)).max(REQUIREMENT_VERDICT_LIMITS.reasons),
  inputDigest: digest,
  evidenceId: digest,
  tested: z
    .strictObject({
      inputDigest: digest,
      testDigest: digest,
      verifierDigest: digest,
      environment: z.string().min(1).max(256).nullable(),
      observedAtMs: atMs
    })
    .nullable()
})
const earlierReview = z.strictObject({
  evidenceId: requirementDigest,
  recorded: RequirementVerdictSchema,
  late: z.boolean(),
  aboutCurrentText: z.boolean(),
  observedAtMs: atMs
})
export const requirementVerdictsResult = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('ok'),
    objectiveId,
    workspaceId: snapshotWorkspaceId.nullable(),
    ...approvalFields,
    asOfMs: atMs,
    workspaceRead: z.enum(['yes', 'not_needed', 'timed_out', 'failed']),
    requirements: z.array(requirementVerdict).max(REQUIREMENTS_MAX),
    history: z
      .strictObject({
        entries: z.array(earlierReview).max(REQUIREMENT_VERDICT_LIMITS.earlier),
        earlierOmitted: z.number().int().nonnegative()
      })
      .optional()
  }),
  requirementsUnavailable
])

export type RequirementVerdictsResult = z.infer<typeof requirementVerdictsResult>
type RequirementVerdicts = Extract<RequirementVerdictsResult, { state: 'ok' }>
/** What was judged about one objective's requirements, without how it is approved or placed. */
export type JudgedRequirements = Pick<RequirementVerdicts, 'requirements' | 'history'>
