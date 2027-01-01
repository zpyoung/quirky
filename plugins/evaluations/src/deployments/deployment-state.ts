import { z } from 'zod'
import {
  actorSchema,
  decisionReasonSchema,
  epochMsSchema,
  sha256Schema,
  tokenSchema
} from '../evidence/evidence-records'
import { deploymentPlanFileSchema } from './deployment-plan'

export const DEPLOYMENT = 'deployment'

const count = z.number().int().nonnegative()

const deploymentPlanSchema = deploymentPlanFileSchema.extend({
  candidateDigest: sha256Schema,
  priorDigest: sha256Schema
})

const assignmentSchema = z.strictObject({
  unitId: tokenSchema,
  /** `shadow` reviews without being able to block, steer or change anything live. */
  arm: z.enum(['shadow', 'candidate', 'baseline']),
  at: epochMsSchema,
  providersDigest: sha256Schema.nullable(),
  outcome: z
    .strictObject({
      kind: z.enum(['agree', 'disagree', 'critical', 'passed', 'failed']),
      costMicros: count.nullable(),
      at: epochMsSchema,
      afterRollback: z.boolean()
    })
    .nullable()
})

const eventSchema = z.strictObject({
  type: tokenSchema,
  at: epochMsSchema,
  by: actorSchema,
  subject: z.string().max(512).nullable()
})

export const deploymentStateSchema = z.strictObject({
  version: z.literal(1),
  deploymentId: tokenSchema,
  planDigest: sha256Schema,
  plan: deploymentPlanSchema,
  phase: z.enum(['shadow', 'trial', 'stopped', 'rolled-back']),
  /** The selection new assignments follow. Rollback puts the prior selection back. */
  selectionDigest: sha256Schema,
  qualified: z
    .strictObject({
      verdictId: tokenSchema,
      verdictDigest: sha256Schema,
      by: actorSchema,
      at: epochMsSchema
    })
    .nullable(),
  liveApproved: z.strictObject({ by: actorSchema, at: epochMsSchema }).nullable(),
  providersDigest: sha256Schema.nullable(),
  assignments: z.array(assignmentSchema),
  spentKnownMicros: count,
  unknownOutcomes: count,
  stopReason: decisionReasonSchema.nullable(),
  events: z.array(eventSchema)
})

export type DeploymentState = z.infer<typeof deploymentStateSchema>
export type DeploymentAssignment = DeploymentState['assignments'][number]
export type AssignmentOutcome = NonNullable<DeploymentAssignment['outcome']>
