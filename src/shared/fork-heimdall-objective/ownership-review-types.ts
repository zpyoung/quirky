import { z } from 'zod'
import { ObjectiveWorkspacePathSchema } from './contract-types'
import { TaskKeySchema } from './plan-schema'

export const OWNERSHIP_DECLARATION_VERSION = 1
/** With one change per undeclared task and one for unplanned files, a lookup stays inside its limit. */
export const OWNERSHIP_DECLARED_CHANGES_MAX = 96
export const OWNERSHIP_FINDING_PATHS_MAX = 1_000
const OWNERSHIP_DECLARED_PATHS_MAX = 256
const RationaleSchema = z
  .string()
  .trim()
  .min(1)
  .max(2_000)
  // The lookup refuses a whole query over one line break.
  .transform((text) => text.replace(/\p{Cc}+/gu, ' '))
const IdSchema = z.string().trim().min(1).max(1_024)
const TokenSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/u)
const TimestampSchema = z.number().int().nonnegative()

export const OwnershipReviewModeSchema = z.enum(['off', 'advisory', 'enforce'])
export type OwnershipReviewMode = z.infer<typeof OwnershipReviewModeSchema>

export const DeclaredOwnershipSchema = z
  .object({
    taskKey: TaskKeySchema,
    /** A mechanism ID or alias from the map, or a new name for behavior nothing implements yet. */
    behavior: TokenSchema,
    role: z.enum(['writer', 'consumer', 'new']),
    paths: z.array(ObjectiveWorkspacePathSchema).max(OWNERSHIP_DECLARED_PATHS_MAX).optional(),
    contracts: z
      .array(
        z
          .object({
            plugin: TokenSchema,
            operation: TokenSchema,
            version: z.number().int().positive()
          })
          .strict()
      )
      .max(64)
      .optional(),
    rationale: RationaleSchema.optional(),
    needsWriterResult: z.boolean().optional()
  })
  .strict()
  .refine((change) => change.role !== 'new' || change.rationale !== undefined, {
    message: 'A new mechanism needs a rationale',
    path: ['rationale']
  })
export type DeclaredOwnership = z.infer<typeof DeclaredOwnershipSchema>

/** Written beside a plan, never inside it: the plan keeps its strict v1 shape. */
export const OwnershipDeclarationSchema = z
  .object({
    version: z.literal(OWNERSHIP_DECLARATION_VERSION),
    changes: z.array(DeclaredOwnershipSchema).max(OWNERSHIP_DECLARED_CHANGES_MAX)
  })
  .strict()
export type OwnershipDeclaration = z.infer<typeof OwnershipDeclarationSchema>

export const OwnershipFindingCodeSchema = z.enum([
  'duplicate-writer',
  'second-writer',
  'stale-mapping',
  'ambiguous-behavior',
  'paths-unknown',
  'new-mechanism',
  'missing-dependency',
  'owner-unavailable',
  'ownership-unknown',
  'declaration-unreadable',
  'unplanned-writer',
  'unreviewed-writer',
  'unneeded-dependency',
  'unlisted-paths',
  'unmapped',
  'undeclared-writer',
  'undeclared-plan',
  'sanctioned',
  'unplanned-paths',
  'mapping-changed'
])
export type OwnershipFindingCode = z.infer<typeof OwnershipFindingCodeSchema>

export const OwnershipFindingSchema = z
  .object({
    code: OwnershipFindingCodeSchema,
    /** Only an objection or a question can hold an enforced run. */
    level: z.enum(['objection', 'question', 'note']),
    taskKeys: z.array(TaskKeySchema),
    behavior: z.string().nullable(),
    mechanism: z
      .object({ id: IdSchema, revision: z.number().int().positive() })
      .strict()
      .nullable(),
    paths: z.array(z.string().min(1)).max(OWNERSHIP_FINDING_PATHS_MAX),
    rationale: z.string().nullable(),
    /** Set when a decision may cover this exact content only. */
    subject: IdSchema.nullable(),
    detail: z.string().min(1).max(2_000)
  })
  .strict()
export type OwnershipFinding = z.infer<typeof OwnershipFindingSchema>

/** One accepted finding: its scope, mechanism revision, reason and the approval that settled it. */
export const OwnershipDecisionSchema = OwnershipFindingSchema.omit({ detail: true, level: true })
  .extend({
    level: z.enum(['objection', 'question']),
    approvalEventId: IdSchema,
    approvedBy: z.literal('owner'),
    decidedAtMs: TimestampSchema
  })
  .strict()
export type OwnershipDecision = z.infer<typeof OwnershipDecisionSchema>

export const OwnershipMechanismEvidenceSchema = z
  .object({
    id: IdSchema,
    revision: z.number().int().positive(),
    behavior: z.string(),
    writers: z.array(z.object({ path: z.string(), declares: z.array(z.string()) }).strict()),
    contract: z.string().nullable(),
    constraints: z.array(z.string()),
    reviewRule: z.object({ id: IdSchema, text: z.string() }).strict(),
    fresh: z.boolean()
  })
  .strict()
export type OwnershipMechanismEvidence = z.infer<typeof OwnershipMechanismEvidenceSchema>

export const OwnershipTargetSchema = z
  .object({ kind: z.enum(['revision', 'patch', 'diff']), id: IdSchema })
  .strict()
export type OwnershipTarget = z.infer<typeof OwnershipTargetSchema>

export const OwnershipAssessmentSchema = z
  .object({
    target: OwnershipTargetSchema,
    /** The plan or content that was assessed. */
    subject: IdSchema,
    digest: IdSchema,
    source: z.enum(['provider', 'map', 'none']),
    basis: z
      .object({
        map: z
          .object({ id: IdSchema, revision: z.number().int(), sourceRevision: IdSchema })
          .strict(),
        commit: IdSchema.nullable()
      })
      .strict()
      .nullable(),
    findings: z.array(OwnershipFindingSchema),
    mechanisms: z.array(OwnershipMechanismEvidenceSchema),
    /** Rules and decisions the provider says already apply. */
    references: z.array(z.string()),
    firstAssessedAtMs: TimestampSchema,
    checkMs: TimestampSchema
  })
  .strict()
export type OwnershipAssessment = z.infer<typeof OwnershipAssessmentSchema>

export const ObjectiveOwnershipReviewSchema = z
  .object({
    mode: OwnershipReviewModeSchema,
    problem: z.string().min(1).nullable(),
    targets: z.array(OwnershipAssessmentSchema),
    /** The latest assessments of this objective, oldest first, for reporting. */
    history: z.array(OwnershipAssessmentSchema),
    decisions: z.array(OwnershipDecisionSchema)
  })
  .strict()
export type ObjectiveOwnershipReview = z.infer<typeof ObjectiveOwnershipReviewSchema>
