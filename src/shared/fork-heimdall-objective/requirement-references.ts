import { z } from 'zod'
import {
  ObjectiveRequirementSchema,
  REQUIREMENT_CONTRACT_VERSION,
  RequirementIdSchema,
  RequirementSourceSchema,
  type RequirementRevision,
  type RequirementSource
} from './requirement-contract'

/** What a caller may see. Sources it was not granted answer exactly like sources that do not exist. */
export type RequirementReferenceGrant = {
  intent: boolean
  sources: 'all' | readonly string[]
}

export const RequirementReferenceFilterSchema = z
  .object({
    revision: z.number().int().min(1).optional(),
    source: RequirementSourceSchema.pick({ kind: true, sourceId: true })
      .partial({ kind: true })
      .extend({ revision: RequirementSourceSchema.shape.revision.optional() })
      .strict()
      .optional()
  })
  .strict()
export type RequirementReferenceFilter = z.infer<typeof RequirementReferenceFilterSchema>

const RequirementReferenceEntrySchema = ObjectiveRequirementSchema.pick({
  id: true,
  kind: true,
  required: true,
  digest: true,
  verification: true
})
  .extend({
    state: z.enum(['approved', 'retired']),
    supersededBy: RequirementIdSchema.nullable(),
    intent: ObjectiveRequirementSchema.shape.text.nullable(),
    source: RequirementSourceSchema.nullable()
  })
  .partial({ kind: true, required: true, digest: true, verification: true })
  .strict()
export type RequirementReferenceEntry = z.infer<typeof RequirementReferenceEntrySchema>

export const RequirementReferencesSchema = z
  .object({
    version: z.literal(REQUIREMENT_CONTRACT_VERSION),
    objectiveId: z.string().min(1),
    approvalRevision: z.number().int().min(1),
    /** False when a later approval exists, so a consumer knows it holds an older scope. */
    current: z.boolean(),
    entries: z.array(RequirementReferenceEntrySchema)
  })
  .strict()
export type RequirementReferences = z.infer<typeof RequirementReferencesSchema>

function sourceGranted(grant: RequirementReferenceGrant, source: RequirementSource): boolean {
  return grant.sources === 'all' || grant.sources.includes(source.sourceId)
}

function sourceSelected(
  grant: RequirementReferenceGrant,
  filter: RequirementReferenceFilter['source'],
  source: RequirementSource
): boolean {
  return (
    filter === undefined ||
    (sourceGranted(grant, source) &&
      source.sourceId === filter.sourceId &&
      (filter.kind === undefined || source.kind === filter.kind) &&
      (filter.revision === undefined || source.revision === filter.revision))
  )
}

/** Read-only view for other services: they learn IDs and status, and nothing here can write back. */
export function projectRequirementReferences(
  approved: RequirementRevision,
  latestRevision: number,
  grant: RequirementReferenceGrant,
  filter: RequirementReferenceFilter = {}
): RequirementReferences {
  const visibleSource = (source: RequirementSource): RequirementSource | null =>
    sourceGranted(grant, source) ? source : null
  return {
    version: REQUIREMENT_CONTRACT_VERSION,
    objectiveId: approved.objectiveId,
    approvalRevision: approved.revision,
    current: approved.revision === latestRevision,
    entries: [
      ...approved.requirements
        .filter((requirement) => sourceSelected(grant, filter.source, requirement.source))
        .map((requirement) => ({
          id: requirement.id,
          kind: requirement.kind,
          required: requirement.required,
          digest: requirement.digest,
          verification: grant.intent ? requirement.verification : null,
          state: 'approved' as const,
          supersededBy: null,
          intent: grant.intent ? requirement.text : null,
          source: visibleSource(requirement.source)
        })),
      ...approved.retired
        .filter((requirement) => sourceSelected(grant, filter.source, requirement.source))
        .map((requirement) => ({
          id: requirement.id,
          state: 'retired' as const,
          supersededBy: requirement.supersededBy,
          intent: null,
          source: visibleSource(requirement.source)
        }))
    ]
  }
}
