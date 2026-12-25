import { z } from 'zod'
import { WatcherTargetSchema } from '../fork-heimdall/fleet-types'
import { remoteReaderSchema } from '../fork-heimdall/remote-reader-schemas'
import {
  RequirementRequestResultSchema,
  RequirementRequestSchema,
  RequirementTrackingStatusSchema
} from './requirement-contract'
import { RequirementEvidenceIdSchema, RequirementEvidenceViewSchema } from './requirement-evidence'
import {
  RequirementReferenceFilterSchema,
  RequirementReferencesSchema
} from './requirement-references'

export const ObjectiveRequirementsRequestSchema = z
  .object({
    target: WatcherTargetSchema,
    filter: RequirementReferenceFilterSchema,
    /** Wording and sources stay withheld unless the reader asks for them. */
    include: z.array(z.enum(['intent', 'source', 'verification'])).max(3),
    /** One evidence locator from an earlier answer. The owner checks it again before it opens it. */
    evidenceId: RequirementEvidenceIdSchema.optional()
  })
  .strict()
export type ObjectiveRequirementsRequest = z.infer<typeof ObjectiveRequirementsRequestSchema>

/** `references` is null until a scope is approved; a proposal is not something to rely on. */
export const ObjectiveRequirementsResultSchema = z
  .object({
    status: z.enum(['not-tracked', ...RequirementTrackingStatusSchema.options]),
    references: RequirementReferencesSchema.nullable(),
    /** Absent unless asked for; null when this host has no current scope it can verify. */
    verification: RequirementEvidenceViewSchema.nullable().optional()
  })
  .strict()
export type ObjectiveRequirementsResult = z.infer<typeof ObjectiveRequirementsResultSchema>

export const ObjectiveRequirementProposalRequestSchema = z
  .object({ target: WatcherTargetSchema, request: RequirementRequestSchema })
  .strict()

export const ObjectiveRequirementsResultReaderSchema = remoteReaderSchema(
  ObjectiveRequirementsResultSchema
)
export const RequirementRequestResultReaderSchema = remoteReaderSchema(
  RequirementRequestResultSchema
)
