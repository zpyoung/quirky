import { z } from 'zod'
import { REQUIREMENTS_MAX, RequirementIdSchema } from './requirement-id'
import {
  RequirementVerificationEntrySchema,
  RequirementVerificationStateSchema
} from './requirement-verification'

export const RequirementEvidenceIdSchema = z.string().regex(/^[0-9a-f]{64}$/u)

/** What the recorded review looked at, so an old pass and a current one never read the same. */
const TestedRequirementSchema = z
  .object({
    member: z.object({ key: z.string(), host: z.string() }).strict(),
    inputDigest: z.string().nullable(),
    testDigest: z.string().nullable(),
    /** The reviewer contract and gates the result was produced under. */
    verifierDigest: z.string().nullable(),
    environment: z.string().nullable(),
    observedAtMs: z.number().int().nonnegative()
  })
  .strict()

const RequirementEvidenceEntrySchema = RequirementVerificationEntrySchema.pick({
  id: true,
  digest: true,
  required: true,
  verdict: true,
  recorded: true,
  applicability: true,
  reasons: true,
  evidenceId: true
})
  .extend({ tested: TestedRequirementSchema.nullable() })
  .strict()
export type RequirementEvidenceEntry = z.infer<typeof RequirementEvidenceEntrySchema>

const RequirementEvidenceDetailSchema = RequirementVerificationEntrySchema.pick({
  reason: true,
  evidence: true
})
  .extend({
    evidenceId: RequirementEvidenceIdSchema,
    requirementId: RequirementIdSchema,
    recorded: RequirementVerificationEntrySchema.shape.recorded.unwrap()
  })
  .strict()

/** Read-only: it reports what the objective's own verifier decided and cannot confer a pass. */
export const RequirementEvidenceViewSchema = RequirementVerificationStateSchema.pick({
  version: true,
  approvedRevision: true,
  asOfMs: true
})
  .extend({
    entries: z.array(RequirementEvidenceEntrySchema).max(REQUIREMENTS_MAX),
    /** The one record asked for by locator. Null when it is not this objective's current scope. */
    detail: RequirementEvidenceDetailSchema.nullable()
  })
  .strict()
export type RequirementEvidenceView = z.infer<typeof RequirementEvidenceViewSchema>
