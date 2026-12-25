import { z } from 'zod'
import { ObjectiveTerritoryGlobSchema } from './contract-types'
import type {
  ObjectiveRequirement,
  ObjectiveRequirementState,
  RequirementRevision
} from './requirement-contract'
import { REQUIREMENTS_MAX, RequirementIdSchema } from './requirement-id'
import { RequirementRepairHistorySchema } from './requirement-repair-history'

export const REQUIREMENT_VERIFICATION_VERSION = 1
export const REQUIREMENT_VERDICT_REASON_MAX_LENGTH = 1_024
export const REQUIREMENT_EVIDENCE_MAX = 16
export const REQUIREMENT_VERIFICATION_INPUTS_MAX = 32

const DigestSchema = z.string().regex(/^[0-9a-f]{64}$/u)
const VersionSchema = z.literal(REQUIREMENT_VERIFICATION_VERSION)
const ReasonSchema = z.string().trim().min(1).max(REQUIREMENT_VERDICT_REASON_MAX_LENGTH)
/** Findings that name the same cause can be corrected by one task. */
const CauseSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u)

export const RequirementVerdictSchema = z.enum(['met', 'partial', 'missing', 'unverified'])
export type RequirementVerdict = z.infer<typeof RequirementVerdictSchema>

export const RequirementEvidenceSchema = z
  .object({
    /** A file reference is a workspace path, optionally with a line or line range. */
    kind: z.enum(['file', 'command', 'observation']),
    ref: z.string().trim().min(1).max(1_024)
  })
  .strict()
export type RequirementEvidence = z.infer<typeof RequirementEvidenceSchema>

const RequirementResultSchema = z
  .object({
    id: RequirementIdSchema,
    verdict: RequirementVerdictSchema,
    reason: ReasonSchema,
    evidence: z.array(RequirementEvidenceSchema).max(REQUIREMENT_EVIDENCE_MAX),
    /** The files the verdict depends on. Left out, the verdict covers the whole workspace. */
    inputs: z
      .array(ObjectiveTerritoryGlobSchema)
      .min(1)
      .max(REQUIREMENT_VERIFICATION_INPUTS_MAX)
      .optional(),
    cause: CauseSchema.optional()
  })
  .strict()
export type RequirementResult = z.infer<typeof RequirementResultSchema>

/** What an independent reviewer declares beside its v1 report, under `requirementResults`. */
export const RequirementResultsReportSchema = z
  .object({
    version: VersionSchema,
    approvedRevision: z.number().int().min(1),
    results: z.array(RequirementResultSchema).max(REQUIREMENTS_MAX)
  })
  .strict()

export class RequirementResultsError extends Error {}

/**
 * Accepts a report only as a whole: an ID that was not asked about, or answered twice, means the
 * reviewer lost track of the list. An ID it left out stays unverified.
 */
export function readRequirementResults(
  input: unknown,
  requested: { approvedRevision: number; ids: readonly string[] }
): Map<string, RequirementResult> {
  if (input === undefined) {
    throw new RequirementResultsError(
      `requirementResults: report a verdict for each of ${requested.ids.join(', ')}.`
    )
  }
  const parsed = RequirementResultsReportSchema.safeParse(input)
  if (!parsed.success) {
    const [issue] = parsed.error.issues
    throw new RequirementResultsError(
      `requirementResults${issue ? `.${issue.path.join('.')}: ${issue.message}` : ''}`
    )
  }
  if (parsed.data.approvedRevision !== requested.approvedRevision) {
    throw new RequirementResultsError(
      `requirementResults.approvedRevision must be ${requested.approvedRevision}`
    )
  }
  const results = new Map<string, RequirementResult>()
  for (const result of parsed.data.results) {
    if (!requested.ids.includes(result.id)) {
      throw new RequirementResultsError(
        `requirementResults names ${result.id}, which this review was not asked about`
      )
    }
    if (results.has(result.id)) {
      throw new RequirementResultsError(`requirementResults repeats ${result.id}`)
    }
    if (result.verdict === 'met' && result.evidence.length === 0) {
      throw new RequirementResultsError(
        `requirementResults says ${result.id} is met without evidence`
      )
    }
    results.set(result.id, result)
  }
  return results
}

export const RequirementApplicabilitySchema = z.enum([
  'applies',
  'stale',
  'unavailable',
  'not-certifying'
])

export const RequirementVerificationEntrySchema = z
  .object({
    id: RequirementIdSchema,
    /** The requirement wording this entry is about. */
    digest: z.string().min(1).max(256),
    required: z.boolean(),
    /** What is true now: a recorded result whose inputs changed reads as unverified. */
    verdict: RequirementVerdictSchema,
    /** What the newest independent review said, kept after it stops applying. */
    recorded: RequirementVerdictSchema.nullable(),
    applicability: RequirementApplicabilitySchema,
    reasons: z.array(z.string().min(1).max(256)).max(32),
    reason: ReasonSchema.nullable(),
    evidence: z.array(RequirementEvidenceSchema).max(REQUIREMENT_EVIDENCE_MAX),
    /** Names the recorded review this entry rests on, without saying what it found. */
    evidenceId: DigestSchema.nullable(),
    /** Names one confirmed gap. Null unless a current review found the requirement partial or missing. */
    findingId: DigestSchema.nullable(),
    cause: CauseSchema.nullable(),
    inputDigest: DigestSchema.nullable(),
    verifiedAtMs: z.number().int().nonnegative().nullable(),
    /** Absent until the run asked for a correction of this requirement. */
    repairs: RequirementRepairHistorySchema.optional()
  })
  .strict()
export type RequirementVerificationEntry = z.infer<typeof RequirementVerificationEntrySchema>

export const RequirementVerificationStateSchema = z
  .object({
    version: VersionSchema,
    approvedRevision: z.number().int().min(1),
    /** When the workspace was last compared with the recorded results. */
    asOfMs: z.number().int().nonnegative(),
    requirements: z.array(RequirementVerificationEntrySchema).max(REQUIREMENTS_MAX)
  })
  .strict()
export type RequirementVerificationState = z.infer<typeof RequirementVerificationStateSchema>

export function unverifiedRequirementEntry(
  requirement: Pick<ObjectiveRequirement, 'id' | 'digest' | 'required'>,
  repairs?: RequirementVerificationEntry['repairs']
): RequirementVerificationEntry {
  return {
    id: requirement.id,
    digest: requirement.digest,
    required: requirement.required,
    verdict: 'unverified',
    recorded: null,
    applicability: 'unavailable',
    reasons: ['missing_result'],
    reason: null,
    evidence: [],
    evidenceId: null,
    findingId: null,
    cause: null,
    inputDigest: null,
    verifiedAtMs: null,
    ...(repairs ? { repairs } : {})
  }
}

/** The last comparison read against the scope approved now, so a reworded requirement starts over. */
export function requirementVerificationFor(
  approved: Pick<RequirementRevision, 'requirements' | 'revision'>,
  state: RequirementVerificationState | null
): RequirementVerificationState {
  return {
    version: REQUIREMENT_VERIFICATION_VERSION,
    approvedRevision: approved.revision,
    asOfMs: state?.asOfMs ?? 0,
    requirements: approved.requirements.map((requirement) => {
      const entry = state?.requirements.find(
        ({ id, digest }) => id === requirement.id && digest === requirement.digest
      )
      return entry
        ? { ...entry, required: requirement.required }
        : unverifiedRequirementEntry(requirement)
    })
  }
}

/** Required IDs without a current independent pass. */
export function unprovenRequirementIds(
  verification: Pick<RequirementVerificationState, 'requirements'>
): string[] {
  return verification.requirements
    .filter(({ required, verdict }) => required && verdict !== 'met')
    .map(({ id }) => id)
}

/** Only an enforced run is held; it is held whenever its proof cannot be read. */
export function requirementProofHolds(state: ObjectiveRequirementState | undefined): boolean {
  return (
    state?.mode !== 'enforced' ||
    (state.status === 'approved' &&
      state.verification !== undefined &&
      state.verification.approvedRevision === state.approvedRevision &&
      unprovenRequirementIds(state.verification).length === 0)
  )
}
