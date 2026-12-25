import { z } from 'zod'
import { WatcherTargetSchema } from '../fork-heimdall/fleet-types'
import { remoteReaderSchema } from '../fork-heimdall/remote-reader-schemas'
import {
  RequirementRequestResultSchema,
  RequirementRequestSchema,
  RequirementTrackingStatusSchema
} from './requirement-contract'
import {
  RequirementReferenceFilterSchema,
  RequirementReferencesSchema
} from './requirement-references'

export const ObjectiveRequirementsRequestSchema = z
  .object({
    target: WatcherTargetSchema,
    filter: RequirementReferenceFilterSchema,
    /** Wording and sources stay withheld unless the reader asks for them. */
    include: z.array(z.enum(['intent', 'source'])).max(2)
  })
  .strict()
export type ObjectiveRequirementsRequest = z.infer<typeof ObjectiveRequirementsRequestSchema>

/** `references` is null until a scope is approved; a proposal is not something to rely on. */
export const ObjectiveRequirementsResultSchema = z
  .object({
    status: z.enum(['not-tracked', ...RequirementTrackingStatusSchema.options]),
    references: RequirementReferencesSchema.nullable()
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
