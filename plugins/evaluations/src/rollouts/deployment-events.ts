import { z } from 'zod'
import { actorSchema, epochMsSchema, sha256Schema, tokenSchema } from '../evidence/evidence-records'
import { approvalSchema } from './approval-checks'
import { deploymentUsageSchema } from './deployment-budget'
import { selectionStateSchema } from './deployment-record'
import { liveOutcomeSchema } from './live-outcome'
import { qualificationEvidenceSchema } from './qualification'
import { assignableRunSchema, assignmentSchema } from './run-assignment'

const stamp = { eventId: tokenSchema, at: epochMsSchema }
const selection = selectionStateSchema
/** The owner's own state, read just before the event. */
const ownerState = {
  selection,
  usage: deploymentUsageSchema.nullable(),
  providers: sha256Schema.nullable()
}

export const deploymentEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...stamp, type: z.literal('approve'), approval: approvalSchema }),
  z.strictObject({ ...stamp, type: z.literal('start-shadow'), selection }),
  z.strictObject({
    ...stamp,
    type: z.literal('start-limited'),
    selection,
    evidence: qualificationEvidenceSchema
  }),
  z.strictObject({
    ...stamp,
    type: z.literal('applied'),
    commandId: tokenSchema,
    selection
  }),
  z.strictObject({
    ...stamp,
    type: z.literal('conflict'),
    commandId: tokenSchema,
    selection
  }),
  z.strictObject({
    ...stamp,
    ...ownerState,
    type: z.literal('assign'),
    run: assignableRunSchema,
    /** This task's assignments in other deployments. Null when they couldn't be read. */
    otherTrials: z.array(assignmentSchema).nullable()
  }),
  z.strictObject({ ...stamp, type: z.literal('outcome'), outcome: liveOutcomeSchema }),
  /** Run on a schedule, so a trial also stops when nothing else happens. */
  z.strictObject({ ...stamp, ...ownerState, type: z.literal('check') }),
  z.strictObject({ ...stamp, ...ownerState, type: z.literal('promote') }),
  z.strictObject({ ...stamp, type: z.literal('rollback'), actor: actorSchema, selection }),
  /** Turns experiments off. What was already promoted is an ordinary pipeline and stays. */
  z.strictObject({ ...stamp, type: z.literal('disable'), actor: actorSchema, selection }),
  z.strictObject({ ...stamp, type: z.literal('cancel'), actor: actorSchema })
])

export type DeploymentEvent = z.infer<typeof deploymentEventSchema>
