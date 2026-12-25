import { z } from 'zod'
import {
  OBJECTIVE_EXISTING_PLAN_MAX_LENGTH,
  ObjectiveRequirementsModeSchema
} from './contract-types'
import {
  OBJECTIVE_PLAN_MAX_TASKS,
  OBJECTIVE_PLAN_REVIEW_TEXT_MAX_LENGTH,
  OBJECTIVE_TASK_MAX_CRITERIA,
  TaskKeySchema
} from './plan-schema'
import { REQUIREMENTS_MAX, RequirementIdSchema } from './requirement-id'
import { RequirementVerificationStateSchema } from './requirement-verification'

export { REQUIREMENTS_MAX, RequirementIdSchema }

export const REQUIREMENT_CONTRACT_VERSION = 1
export const REQUIREMENT_MAPPINGS_MAX = OBJECTIVE_PLAN_MAX_TASKS * OBJECTIVE_TASK_MAX_CRITERIA
/** Long enough for a whole brief or imported plan, so deriving never cuts an obligation short. */
export const REQUIREMENT_TEXT_MAX_LENGTH = OBJECTIVE_EXISTING_PLAN_MAX_LENGTH
export const REQUIREMENT_EXCERPT_MAX_LENGTH = 280
export const REQUIREMENT_SUMMARY_MAX_LENGTH = 2_000
export const REQUIREMENT_SOURCES_MAX = 64
const RETIRED_REQUIREMENTS_MAX = 4_096
const REQUIREMENT_CHANGES_MAX = RETIRED_REQUIREMENTS_MAX

const RefSchema = z.string().trim().min(1).max(1_024)
const DigestSchema = z.string().trim().min(1).max(256)
const TimestampSchema = z.number().int().nonnegative()
const RevisionSchema = z.number().int().min(1)
const TextSchema = z.string().trim().min(1).max(REQUIREMENT_TEXT_MAX_LENGTH)
const ReasonSchema = z.string().trim().min(1).max(OBJECTIVE_PLAN_REVIEW_TEXT_MAX_LENGTH)
const VersionSchema = z.literal(REQUIREMENT_CONTRACT_VERSION)

export const RequirementKindSchema = z.enum(['deliver', 'preserve'])
export type RequirementKind = z.infer<typeof RequirementKindSchema>

export const RequirementSourceKindSchema = z.enum([
  'brief',
  'imported-plan',
  'resource',
  'scenario',
  'owner'
])
export type RequirementSourceKind = z.infer<typeof RequirementSourceKindSchema>

const RequirementLineRangeSchema = z
  .object({ startLine: z.number().int().min(1), endLine: z.number().int().min(1) })
  .strict()
export type RequirementLineRange = z.infer<typeof RequirementLineRangeSchema>

/** `digest` and `itemDigest` were computed by the owning host at review; `link` only navigates. */
export const RequirementSourceSchema = z
  .object({
    kind: RequirementSourceKindSchema,
    sourceId: RefSchema,
    itemId: RefSchema,
    revision: RefSchema.nullable(),
    range: RequirementLineRangeSchema.nullable(),
    digest: DigestSchema,
    itemDigest: DigestSchema,
    link: z.string().trim().url().max(2_048).optional()
  })
  .strict()
export type RequirementSource = z.infer<typeof RequirementSourceSchema>

export const ObjectiveRequirementSchema = z
  .object({
    id: RequirementIdSchema,
    kind: RequirementKindSchema,
    required: z.boolean(),
    text: TextSchema,
    verification: ReasonSchema.nullable(),
    /** Identifies what was approved, not where it came from, so reordering a source changes nothing. */
    digest: DigestSchema,
    source: RequirementSourceSchema
  })
  .strict()
export type ObjectiveRequirement = z.infer<typeof ObjectiveRequirementSchema>

export const RetiredRequirementSchema = z
  .object({
    id: RequirementIdSchema,
    source: RequirementSourceSchema,
    retiredInRevision: RevisionSchema,
    supersededBy: RequirementIdSchema.nullable()
  })
  .strict()
export type RetiredRequirement = z.infer<typeof RetiredRequirementSchema>

export const RequirementSourceRevisionSchema = RequirementSourceSchema.pick({
  kind: true,
  sourceId: true,
  revision: true,
  digest: true
}).strict()
export type RequirementSourceRevision = z.infer<typeof RequirementSourceRevisionSchema>

const RequirementScopeFields = {
  version: VersionSchema,
  sources: z.array(RequirementSourceRevisionSchema).min(1).max(REQUIREMENT_SOURCES_MAX),
  sourceDigest: DigestSchema,
  requirements: z.array(ObjectiveRequirementSchema).min(1).max(REQUIREMENTS_MAX),
  retired: z.array(RetiredRequirementSchema).max(RETIRED_REQUIREMENTS_MAX),
  /** The highest ID number ever issued, including proposals that added and later dropped one. */
  highestIssuedId: z.number().int().min(1)
}

/** Heimdall's approval command carries no person identity, so the actor names the approval event. */
export const RequirementApprovalActorSchema = z
  .object({ kind: z.literal('approval-command'), approvalEventId: RefSchema })
  .strict()

export const RequirementRevisionSchema = z
  .object({
    ...RequirementScopeFields,
    projectId: RefSchema,
    objectiveId: RefSchema,
    revision: RevisionSchema,
    predecessor: RevisionSchema.nullable(),
    approval: z
      .object({
        actor: RequirementApprovalActorSchema,
        reason: ReasonSchema,
        approvedAtMs: TimestampSchema
      })
      .strict()
  })
  .strict()
export type RequirementRevision = z.infer<typeof RequirementRevisionSchema>

export const RequirementChangeKindSchema = z.enum([
  'added',
  'corrected',
  'relinked',
  'weakened',
  'removed',
  'superseded'
])
export type RequirementChangeKind = z.infer<typeof RequirementChangeKindSchema>

export const RequirementChangeSchema = z
  .object({
    kind: RequirementChangeKindSchema,
    requirementId: RequirementIdSchema,
    /** Set when a new requirement carries the source ID of a retired one: the two are not the same. */
    reusesSourceOf: RequirementIdSchema.optional()
  })
  .strict()
export type RequirementChange = z.infer<typeof RequirementChangeSchema>

const REDUCING_CHANGES: ReadonlySet<RequirementChangeKind> = new Set([
  'weakened',
  'removed',
  'superseded'
])

export function reducedRequirementIds(changes: readonly RequirementChange[]): string[] {
  return [
    ...new Set(
      changes
        .filter((change) => REDUCING_CHANGES.has(change.kind))
        .map((change) => change.requirementId)
    )
  ]
}

/** Source text no requirement was derived from, listed so a reviewer can see what was left out. */
export const UncapturedSourceSchema = z
  .object({
    kind: RequirementSourceKindSchema,
    sourceId: RefSchema,
    range: RequirementLineRangeSchema
  })
  .strict()
export type UncapturedSource = z.infer<typeof UncapturedSourceSchema>

export const RequirementProposalSchema = z
  .object({
    ...RequirementScopeFields,
    id: RefSchema,
    /** The approved revision this was written against; 0 before anything is approved. */
    baseRevision: z.number().int().nonnegative(),
    reason: ReasonSchema,
    changes: z.array(RequirementChangeSchema).max(REQUIREMENT_CHANGES_MAX),
    uncaptured: z.array(UncapturedSourceSchema).max(REQUIREMENTS_MAX)
  })
  .strict()
export type RequirementProposal = z.infer<typeof RequirementProposalSchema>

const RequirementDraftFields = {
  text: TextSchema,
  kind: RequirementKindSchema,
  required: z.boolean(),
  verification: ReasonSchema.nullable()
}

export const RequirementEditSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add'), ...RequirementDraftFields }).strict(),
  z
    .object({
      op: z.literal('correct'),
      id: RequirementIdSchema,
      text: RequirementDraftFields.text.optional(),
      kind: RequirementDraftFields.kind.optional(),
      required: RequirementDraftFields.required.optional(),
      verification: RequirementDraftFields.verification.optional()
    })
    .strict(),
  z.object({ op: z.literal('remove'), id: RequirementIdSchema }).strict(),
  z
    .object({
      op: z.literal('supersede'),
      id: RequirementIdSchema,
      replacement: z.object(RequirementDraftFields).strict()
    })
    .strict()
])
export type RequirementEdit = z.infer<typeof RequirementEditSchema>

const RequirementSourceKeySchema = RequirementSourceSchema.pick({
  kind: true,
  sourceId: true
}).strict()

export const RequirementRequestSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('edit'),
      version: VersionSchema,
      baseRevision: z.number().int().nonnegative(),
      reason: ReasonSchema,
      edits: z.array(RequirementEditSchema).min(1).max(REQUIREMENTS_MAX)
    })
    .strict(),
  z
    .object({
      kind: z.literal('source'),
      version: VersionSchema,
      baseRevision: z.number().int().nonnegative(),
      reason: ReasonSchema,
      source: RequirementSourceSchema.pick({
        kind: true,
        sourceId: true,
        revision: true,
        link: true
      }).strict(),
      text: z.string().min(1).max(REQUIREMENT_TEXT_MAX_LENGTH),
      /** Names the source this one takes over from, so relinking a brief keeps its requirement IDs. */
      replaces: RequirementSourceKeySchema.optional()
    })
    .strict(),
  z.object({ kind: z.literal('withdraw'), version: VersionSchema, proposalId: RefSchema }).strict()
])
export type RequirementRequest = z.infer<typeof RequirementRequestSchema>

export const RequirementRequestRefusalSchema = z.enum([
  'not-tracked',
  'unsupported',
  'stale-revision',
  'unknown-requirement',
  'retired-requirement',
  'proposal-not-found',
  'no-change',
  'empty-scope',
  'too-many-requirements',
  'watcher-ended'
])
export type RequirementRequestRefusal = z.infer<typeof RequirementRequestRefusalSchema>

export const RequirementRequestResultSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('proposed'),
      proposalId: RefSchema,
      changes: z.array(RequirementChangeSchema),
      reducedIds: z.array(RequirementIdSchema)
    })
    .strict(),
  z.object({ status: z.literal('withdrawn'), proposalId: RefSchema }).strict(),
  z
    .object({
      status: z.literal('refused'),
      reason: RequirementRequestRefusalSchema,
      detail: z.string().max(2_048)
    })
    .strict()
])
export type RequirementRequestResult = z.infer<typeof RequirementRequestResultSchema>

/** What a planner or an amending owner declares beside its plan, under the `requirements` key. */
export const RequirementMappingReportSchema = z
  .object({
    version: VersionSchema,
    approvedRevision: RevisionSchema,
    mappings: z
      .array(
        z
          .object({
            taskKey: TaskKeySchema,
            criterionIndex: z
              .number()
              .int()
              .nonnegative()
              .max(OBJECTIVE_TASK_MAX_CRITERIA - 1)
              .optional(),
            requirementIds: z.array(RequirementIdSchema).min(1).max(REQUIREMENTS_MAX)
          })
          .strict()
      )
      .max(REQUIREMENT_MAPPINGS_MAX)
  })
  .strict()
export type RequirementMappingReport = z.infer<typeof RequirementMappingReportSchema>

/** A stored mapping names the text it was made against, so a correction outdates only that mapping. */
export const RequirementMappingSchema = z
  .object({
    taskKey: TaskKeySchema,
    criterionIndex: z.number().int().nonnegative().nullable(),
    requirements: z
      .array(z.object({ id: RequirementIdSchema, digest: DigestSchema }).strict())
      .min(1)
      .max(REQUIREMENTS_MAX)
  })
  .strict()
export type RequirementMapping = z.infer<typeof RequirementMappingSchema>
export const RequirementMappingsSchema = z
  .array(RequirementMappingSchema)
  .max(REQUIREMENT_MAPPINGS_MAX)

export const RequirementCoverageStateSchema = z.enum(['planned', 'outdated', 'uncovered'])
export type RequirementCoverageState = z.infer<typeof RequirementCoverageStateSchema>

/** Planning coverage only: a planned requirement has a task, not proof that the task met it. */
export const RequirementTargetCoverageSchema = z
  .object({
    kind: z.enum(['revision', 'patch']),
    id: RefSchema,
    complete: z.boolean(),
    uncoveredIds: z.array(RequirementIdSchema).max(REQUIREMENTS_MAX),
    outdatedIds: z.array(RequirementIdSchema).max(REQUIREMENTS_MAX)
  })
  .strict()
export type RequirementTargetCoverage = z.infer<typeof RequirementTargetCoverageSchema>

export const RequirementTrackingStatusSchema = z.enum([
  'unsupported',
  'awaiting-approval',
  'approved'
])

/** The decision input: which approval is open and which plans are complete, never requirement text. */
export const ObjectiveRequirementStateSchema = z
  .object({
    mode: ObjectiveRequirementsModeSchema,
    status: RequirementTrackingStatusSchema,
    approvedRevision: RevisionSchema.nullable(),
    pending: z
      .object({
        proposalId: RefSchema,
        baseRevision: z.number().int().nonnegative(),
        digest: DigestSchema,
        summary: z.string().trim().min(1).max(REQUIREMENT_SUMMARY_MAX_LENGTH),
        reducedIds: z.array(RequirementIdSchema).max(REQUIREMENTS_MAX)
      })
      .strict()
      .nullable(),
    targets: z.array(RequirementTargetCoverageSchema),
    /** Absent when this host cannot verify, which an enforced run treats as unproven. */
    verification: RequirementVerificationStateSchema.optional()
  })
  .strict()
export type ObjectiveRequirementState = z.infer<typeof ObjectiveRequirementStateSchema>

export const ObjectiveDetailRequirementSchema = ObjectiveRequirementSchema.pick({
  id: true,
  kind: true,
  required: true,
  digest: true
})
  .extend({
    excerpt: z.string().min(1).max(REQUIREMENT_EXCERPT_MAX_LENGTH),
    verification: z.string().min(1).max(REQUIREMENT_EXCERPT_MAX_LENGTH).nullable(),
    source: RequirementSourceSchema,
    coverage: RequirementCoverageStateSchema,
    taskKeys: z.array(TaskKeySchema).max(OBJECTIVE_PLAN_MAX_TASKS)
  })
  .strict()
export type ObjectiveDetailRequirement = z.infer<typeof ObjectiveDetailRequirementSchema>

export const ObjectiveDetailRequirementsSchema = z
  .object({
    /** The version the objective asked for, which may be newer than this host understands. */
    version: RevisionSchema,
    mode: ObjectiveRequirementsModeSchema,
    status: RequirementTrackingStatusSchema,
    unsupportedReason: z.enum(['contract-version', 'read-only-storage']).optional(),
    approvedRevision: RevisionSchema.nullable(),
    planRevision: RevisionSchema.nullable(),
    sourceDigest: DigestSchema.nullable(),
    /** The enrolled brief or plan no longer matches what was approved. The approval still stands. */
    sourceChanged: z.boolean(),
    complete: z.boolean(),
    uncoveredIds: z.array(RequirementIdSchema).max(REQUIREMENTS_MAX),
    outdatedIds: z.array(RequirementIdSchema).max(REQUIREMENTS_MAX),
    requirements: z.array(ObjectiveDetailRequirementSchema).max(REQUIREMENTS_MAX),
    pending: z
      .object({
        proposalId: RefSchema,
        baseRevision: z.number().int().nonnegative(),
        reason: ReasonSchema,
        summary: z.string().trim().min(1).max(REQUIREMENT_SUMMARY_MAX_LENGTH),
        changes: z.array(RequirementChangeSchema).max(REQUIREMENT_CHANGES_MAX),
        reducedIds: z.array(RequirementIdSchema).max(REQUIREMENTS_MAX),
        uncaptured: z.array(UncapturedSourceSchema).max(REQUIREMENTS_MAX)
      })
      .strict()
      .nullable(),
    /** Independent results, kept apart from planning coverage. A host that cannot verify omits it. */
    verification: RequirementVerificationStateSchema.optional()
  })
  .strict()
export type ObjectiveDetailRequirements = z.infer<typeof ObjectiveDetailRequirementsSchema>

/** Optional fields a loop, eval or tracker item can carry to name the approved scope it serves. */
export const RequirementReferenceSchema = z
  .object({
    version: VersionSchema,
    objectiveId: RefSchema,
    approvalRevision: RevisionSchema,
    requirementIds: z.array(RequirementIdSchema).min(1).max(REQUIREMENTS_MAX)
  })
  .strict()
export type RequirementReference = z.infer<typeof RequirementReferenceSchema>

export type RequirementSnapshot = {
  version: 1
  objectiveId: string
  revision: number
  required: { id: string; digest: string }[]
}

/** The minimal shape other services check work against. Null when nothing approved is required. */
export function requirementSnapshot(revision: RequirementRevision): RequirementSnapshot | null {
  const required = revision.requirements
    .filter((requirement) => requirement.required)
    .map(({ id, digest }) => ({ id, digest }))
  return required.length === 0
    ? null
    : {
        version: REQUIREMENT_CONTRACT_VERSION,
        objectiveId: revision.objectiveId,
        revision: revision.revision,
        required
      }
}
