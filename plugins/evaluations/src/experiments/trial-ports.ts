import type { BudgetQuality } from '@quirky/plugin-sdk/budget-reservations'
import { z } from 'zod'
import {
  epochMsSchema,
  sha256Schema,
  tokenSchema,
  type DecisionReason
} from '../evidence/evidence-records'
import { trialLimitsSchema, type ExperimentPlan } from './experiment-plan'
import type { TrialResult } from './trial-result'
import type { PlannedTrial } from './trial-schedule'

export const trialSendSchema = z.strictObject({
  operationId: tokenSchema,
  trial: z.strictObject({
    operationId: tokenSchema,
    blockId: tokenSchema,
    armId: tokenSchema,
    caseId: tokenSchema,
    repeat: z.number().int().positive(),
    ordinal: z.number().int().nonnegative()
  }),
  planDigest: sha256Schema,
  limits: trialLimitsSchema,
  /** The launcher refuses to start after this. */
  expiresAt: epochMsSchema
})

export type TrialSend = z.infer<typeof trialSendSchema>

export type LaunchReply =
  | { status: 'started'; reference: string }
  /**
   * A refusal is saved under its operation ID, so nothing can start under that ID any more. When
   * the launcher is unavailable, only this one request is known not to have been sent.
   */
  | { status: 'not-started'; reason: DecisionReason; isUnavailable: boolean }
  | { status: 'unknown' }

/** Amounts are whole and only grow. Null is unknown. */
type TrialCost = { currency: string; micros: number } | null

export type TrialProgress =
  | { status: 'unknown' }
  | { status: 'running'; startedAt: number; cost: TrialCost }
  | {
      status: 'ended'
      /** May come later than the end. */
      cost: TrialCost
      quality: BudgetQuality
      /** From `startedAt` to the end, because the time limit counts it. Null is unknown. */
      activeMs: number | null
      /** No later answer will know more. Say it for an estimate that nothing will correct, too. */
      isFinal: boolean
    }

/** A thrown error or a lost answer says nothing about what happened. */
export type TrialLauncher = {
  /** Only `measured` when agents really did the work. A plan of the other nature is refused. */
  readonly nature: ExperimentPlan['nature']
  /** True only when no trial can pass the cost or time in its `limits`, even while nobody looks. */
  readonly enforcesLimits: boolean
  /** One operation ID starts at most one run: a repeat gets the first saved answer. */
  start(send: TrialSend): Promise<LaunchReply>
  /** `missing` doesn't prove that nothing will start: the request may still be on its way. */
  find(operationId: string): Promise<LaunchReply | { status: 'missing' }>
  observe(reference: string): Promise<TrialProgress>
  /** Takes the operation ID of the start, and is safe to repeat. `ended` means the agent is gone. */
  stop(operationId: string, reference: string): Promise<{ ended: boolean }>
}

export type TrialScorer = {
  /**
   * Independent of the worker. Null while it isn't ready. A trial that the launcher ended at a limit
   * is a `timeout`. An answer can be lost or come late, so a repeat for the same trial must be safe.
   */
  score(trial: PlannedTrial, reference: string): Promise<TrialResult | null>
}
