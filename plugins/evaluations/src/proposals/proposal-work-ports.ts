import { z } from 'zod'
import {
  decisionReasonSchema,
  epochMsSchema,
  sha256Schema,
  tokenSchema
} from '../evidence/evidence-records'
import type { LaunchReply } from '../experiments/trial-ports'

const amount = z.number().int().nonnegative()

export const workRequestSchema = z.strictObject({
  operationId: tokenSchema,
  kind: z.enum(['search', 'experiment']),
  proposalId: tokenSchema,
  /** The event that authorized the money. */
  authorizationId: tokenSchema,
  /** The frozen plan to run, which is stored under this digest. Null for a search. */
  planDigest: sha256Schema.nullable(),
  /** The objective to search for. Null for an experiment. */
  objectiveDigest: sha256Schema.nullable(),
  /** All that the work may spend. */
  limitMicros: amount,
  /** The receiver refuses to start after this. */
  expiresAt: epochMsSchema
})

export type WorkRequest = z.infer<typeof workRequestSchema>

/** What a closed row says about its work. */
export const workNoteSchema = z.strictObject({
  /** Set when nothing started. */
  refusal: decisionReasonSchema.nullable(),
  /** Null when nobody measured it. The whole limit then stays charged. */
  chargedMicros: amount.nullable()
})

export type WorkProgress =
  | { status: 'unknown' }
  | { status: 'running' }
  /** Nothing runs any more and the spend won't change. Null means that it never became known. */
  | { status: 'ended'; chargedMicros: number | null }

/**
 * Runs the search or the experiment of a proposal. The promises are those of `TrialLauncher`: one
 * operation ID starts at most one, a refusal is saved, and an expired request never starts.
 */
export type ProposalWork = {
  start(request: WorkRequest): Promise<LaunchReply>
  /** `missing` doesn't prove that nothing will start: the request may still be on its way. */
  find(operationId: string): Promise<LaunchReply | { status: 'missing' }>
  observe(reference: string): Promise<WorkProgress>
  /** Safe to repeat. The work has stopped only when `observe` says that it ended. */
  stop(operationId: string, reference: string): Promise<void>
}
