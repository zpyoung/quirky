import { z } from 'zod'
import {
  RequirementKindSchema,
  RequirementSourceKindSchema
} from '../fork-heimdall-objective/requirement-contract'
import { snapshotWorkspaceId } from './execution-snapshots'
import { projectScope } from './project-catalog'

export const APPROVED_REQUIREMENT_LIMITS = {
  /** Objectives on one page of a list. */
  objectives: 100,
  /** UTF-8 bytes of one answer. A requirement can hold more, so its text spans pages. */
  pageBytes: 48 * 1024,
  /** A longer source ID is a sentence rather than a name, so it is withheld. */
  sourceId: 200
} as const

export const objectiveId = z.string().min(1).max(200)
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
export const requirementId = z.string().min(1).max(32)
export const requirementDigest = z.string().min(1).max(256)
const cursor = z.string().min(1).max(300)
const line = z.number().int().min(1)
const sourceName = z.string().min(1).max(APPROVED_REQUIREMENT_LIMITS.sourceId).nullable()

export const approvalFields = {
  status: z.enum(['not-tracked', 'unsupported', 'unreadable', 'awaiting-approval', 'approved']),
  unsupportedReason: z.enum(['contract-version', 'read-only-storage']).optional(),
  revision: revision.nullable(),
  sourceDigest: requirementDigest.nullable(),
  changePending: z.boolean(),
  sourceChanged: z.boolean()
}
/** Heimdall isn't running on this host. It says nothing about what is approved. */
export const requirementsUnavailable = z.strictObject({ state: z.literal('unavailable') })

export const approvedRequirementsListParams = z.strictObject({
  projectKey: projectScope,
  cursor: cursor.optional()
})
export const approvedRequirementsListResult = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('ok'),
    objectives: z
      .array(
        z.strictObject({
          objectiveId,
          workspaceId: snapshotWorkspaceId.nullable(),
          ...approvalFields,
          ended: z.boolean()
        })
      )
      .max(APPROVED_REQUIREMENT_LIMITS.objectives),
    cursor: cursor.nullable()
  }),
  requirementsUnavailable
])

export const approvedRequirementsReadParams = z.strictObject({
  projectKey: projectScope,
  objectiveId,
  revision: revision.optional(),
  cursor: cursor.optional()
})
const approvedRequirement = z.strictObject({
  id: requirementId,
  kind: RequirementKindSchema,
  required: z.boolean(),
  digest: requirementDigest,
  text: z.string().min(1),
  offset: z.number().int().nonnegative(),
  more: z.boolean(),
  verificationWording: z.string().nullable(),
  source: z.strictObject({
    kind: RequirementSourceKindSchema,
    sourceId: sourceName,
    revision: sourceName,
    range: z.strictObject({ startLine: line, endLine: line }).nullable(),
    digest: requirementDigest,
    itemDigest: requirementDigest
  })
})
export const approvedRequirementsReadResult = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('ok'),
    objectiveId,
    ...approvalFields,
    /** False when a newer revision is approved now. */
    current: z.boolean(),
    requirements: z.array(approvedRequirement),
    cursor: cursor.nullable()
  }),
  requirementsUnavailable
])

export type ApprovedRequirement = z.infer<typeof approvedRequirement>
export type ApprovedRequirementsListResult = z.infer<typeof approvedRequirementsListResult>
export type ApprovedRequirementsReadResult = z.infer<typeof approvedRequirementsReadResult>
export type ListedObjective = Extract<
  ApprovedRequirementsListResult,
  { state: 'ok' }
>['objectives'][number]
