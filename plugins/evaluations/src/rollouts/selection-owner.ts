import { z } from 'zod'
import {
  decisionReasonSchema,
  epochMsSchema,
  sha256Schema,
  tokenSchema
} from '../evidence/evidence-records'
import { trialSpendSchema } from './deployment-budget'
import { selectionStateSchema, trialTermsSchema } from './deployment-record'
import type { LiveOutcome } from './live-outcome'
import { assignmentSchema } from './run-assignment'
import { selectionCommandSchema } from './selection-command'

export const selectionRequestSchema = z.strictObject({
  operationId: tokenSchema,
  command: selectionCommandSchema,
  deploymentDigest: sha256Schema,
  /** The owner's approval that a start or promotion rests on. Null for a restore, which needs none. */
  approvalId: tokenSchema.nullable(),
  /** From then on the owner refuses it: an approval has run out or the exposure is over. */
  expiresAt: epochMsSchema.nullable(),
  /** Set when a trial starts. The owner then draws the arm of each run itself, with `assignRun`. */
  trial: trialTermsSchema.nullable()
})

const selection = selectionStateSchema

export const applyReplySchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('applied'), selection, at: epochMsSchema }),
  /** Nothing was written, because the selection had moved on. */
  z.object({ status: z.literal('conflict'), selection }),
  /** Nothing was written, and this command never will be. */
  z.object({ status: z.literal('refused'), selection, reason: decisionReasonSchema })
])

export const ownerReadingSchema = z.object({
  /** Now. */
  selection,
  /** What the command we asked about left behind. Null until it lands. */
  applied: z.object({ selection, at: epochMsSchema }).nullable(),
  /** Null when the owner can't tell. */
  spend: trialSpendSchema.nullable(),
  /** What serves runs now. Null is unknown. */
  providers: sha256Schema.nullable(),
  /** The next ones after the `known` first, in the order they were drawn. */
  assignments: z.array(assignmentSchema),
  hasMore: z.boolean()
})

export const reviewRequestSchema = z.strictObject({
  operationId: tokenSchema,
  deploymentId: tokenSchema,
  /** Candidate runs whose mandatory checks have been read, up to now. */
  reviewedRuns: z.number().int().positive()
})

/** `refused` when there is no such trial, or fewer runs than that. */
export const reviewReplySchema = z.object({ status: z.enum(['recorded', 'refused']) })

export type SelectionRequest = z.infer<typeof selectionRequestSchema>
export type ApplyReply = z.infer<typeof applyReplySchema>
export type OwnerReading = z.infer<typeof ownerReadingSchema>
export type ReviewRequest = z.infer<typeof reviewRequestSchema>
export type OwnerQuestion = {
  cohortKey: string
  deploymentId: string
  /** The command we wait for, if any. */
  commandId: string | null
  /** How many assignments we have. */
  known: number
}

/**
 * The plugin that keeps the live selection and starts runs. It works while Evaluations is off, so it
 * draws arms with `assignRun` and closes a trial at its end, at its cap on runs, cost or time, and
 * while too many candidate runs await a review, without asking. An error or a lost answer says nothing
 * about what happened.
 */
export type SelectionOwner = {
  /** One consistent view, so no run can be drawn between the selection and the assignments. */
  read(question: OwnerQuestion): Promise<OwnerReading>
  /**
   * Compares and swaps on `expectedRevision`. A command ID is remembered once it was applied, and
   * then always answers `applied` with the state it left behind. A restore needs no approval. It
   * goes back to the prior of its own trial or of an earlier one in this cohort, or leaves `active`
   * as it is and only writes the next revision, which fences off an earlier command.
   */
  apply(request: SelectionRequest): Promise<ApplyReply>
  /** Lets it draw more candidate runs, inside the approved cap. The highest count stays. */
  review(request: ReviewRequest): Promise<z.infer<typeof reviewReplySchema>>
}

export type OutcomeSource = {
  /** Whatever is known about these runs, corrections included. A repeat is fine. */
  read(runIds: readonly string[]): Promise<readonly LiveOutcome[]>
}
