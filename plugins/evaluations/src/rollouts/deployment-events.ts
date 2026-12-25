import { z } from 'zod'
import {
  actorSchema,
  configurationRefSchema,
  decisionReasonSchema,
  epochMsSchema,
  sha256Schema,
  tokenSchema
} from '../evidence/evidence-records'
import { approvalSchema } from './approval-checks'
import { deploymentUsageSchema } from './deployment-budget'
import { selectionStateSchema } from './deployment-record'
import { liveOutcomeSchema } from './live-outcome'
import { qualificationEvidenceSchema } from './qualification'
import { assignmentSchema } from './run-assignment'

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
    selection,
    /** By the owner's clock. We may learn of it much later. */
    appliedAt: epochMsSchema
  }),
  z.strictObject({
    ...stamp,
    type: z.literal('conflict'),
    commandId: tokenSchema,
    selection
  }),
  /** The owner won't write this command, and says so for good. */
  z.strictObject({
    ...stamp,
    type: z.literal('refused'),
    commandId: tokenSchema,
    reason: decisionReasonSchema,
    selection
  }),
  /** Read back from the owner, which draws the arm and stores it together with the run. */
  z.strictObject({ ...stamp, type: z.literal('assigned'), assignment: assignmentSchema }),
  z.strictObject({
    ...stamp,
    type: z.literal('outcomes'),
    outcomes: z.array(liveOutcomeSchema).min(1)
  }),
  /** What a rollback would return to has itself been taken back. */
  z.strictObject({
    ...stamp,
    type: z.literal('restore-target'),
    restoreTo: configurationRefSchema
  }),
  /** Run on a schedule, so a trial also stops when nothing else happens. */
  z.strictObject({ ...stamp, ...ownerState, type: z.literal('check') }),
  z.strictObject({ ...stamp, ...ownerState, type: z.literal('promote') }),
  /** Someone replaced the promoted candidate, and not through another deployment. */
  z.strictObject({ ...stamp, type: z.literal('edited'), selection }),
  /** A stop goes by the last known selection, so it never waits for the owner. */
  z.strictObject({ ...stamp, type: z.literal('rollback'), actor: actorSchema }),
  /** Turns experiments off. What was already promoted is an ordinary pipeline and stays. */
  z.strictObject({ ...stamp, type: z.literal('disable'), actor: actorSchema }),
  z.strictObject({ ...stamp, type: z.literal('cancel'), actor: actorSchema })
])

export type DeploymentEvent = z.infer<typeof deploymentEventSchema>
