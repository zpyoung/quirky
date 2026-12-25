import { z } from 'zod'
import { ObjectiveRevisionSchema } from './adaptive-objective'
import { ObjectiveExplanationSchema, type LoopObservation } from './adaptive-observation'
import { LoopAgentGateSchema } from './loop-agent-gate'
import { LoopBudgetGateSchema } from './loop-budget-gate'
import type { DecideNextInput } from './loop-decision-rules'
import {
  HoldSignalsSchema,
  LoopConfigSchema,
  LoopRuntimeStateSchema,
  type IterationRecord
} from './loop-types'

const AttemptSchema = z
  .object({ n: z.number().int().nonnegative(), attempt: z.number().int().nonnegative() })
  .strict()

/**
 * What a decision read, naming stored evidence by position instead of copying it. Iterations and
 * observations are append-only, so the same positions give the same input after a restart.
 */
export const LoopDecisionBasisSchema = z
  .object({
    loop: LoopConfigSchema,
    state: LoopRuntimeStateSchema,
    now: z.number(),
    hold: HoldSignalsSchema,
    queue: z
      .array(
        z
          .object({
            id: z.string(),
            position: z.number(),
            state: z.enum(['pending', 'in-flight', 'done']),
            claim: z.number().optional()
          })
          .strict()
      )
      .optional(),
    objective: ObjectiveRevisionSchema,
    currentInput: z.string().nullable(),
    attemptsSince: z.number(),
    reviewedHitsThrough: z.number(),
    observationsThrough: z.number().int().nonnegative(),
    budget: LoopBudgetGateSchema.optional(),
    agents: LoopAgentGateSchema.optional(),
    iterationsThrough: AttemptSchema.nullable(),
    latest: AttemptSchema.extend({
      settlement: z.enum(['settled', 'crashed', 'unverifiable', 'aborted', 'unconfirmed']),
      usageLimit: z
        .object({ provider: z.enum(['claude', 'codex']), resetsAt: z.number().nullable() })
        .strict()
        .nullable()
    }).nullable()
  })
  .strict()
export type LoopDecisionBasis = z.infer<typeof LoopDecisionBasisSchema>

export const LoopDecisionRecordSchema = z
  .object({
    seq: z.number().int().min(1),
    at: z.number(),
    explanation: ObjectiveExplanationSchema,
    basis: LoopDecisionBasisSchema
  })
  .strict()
export type LoopDecisionRecord = z.infer<typeof LoopDecisionRecordSchema>

type AdaptiveDecisionInput = DecideNextInput & Required<Pick<DecideNextInput, 'adaptive'>>

export function decisionBasis(input: AdaptiveDecisionInput): LoopDecisionBasis {
  const { adaptive, history, latest, queue } = input
  const last = history.at(-1)
  // older builds parse this strictly, and no decision here reads any of these settings
  const {
    checkpoints: _checkpoints,
    budget: _budget,
    flowQueries: _flowQueries,
    handoff: _handoff,
    referee: _referee,
    agents: _agents,
    race: _race,
    resetApproval: _resetApproval,
    ...loop
  } = input.loop
  return {
    loop,
    state: input.state,
    now: input.now,
    hold: input.hold,
    ...(queue
      ? {
          queue: queue.map(({ id, position, state, claim }) => ({
            id,
            position,
            state,
            ...(claim === undefined ? {} : { claim })
          }))
        }
      : {}),
    objective: adaptive.objective,
    currentInput: adaptive.currentInput,
    attemptsSince: adaptive.attemptsSince,
    reviewedHitsThrough: adaptive.reviewedHitsThrough,
    observationsThrough: adaptive.observations.at(-1)?.seq ?? 0,
    ...(input.budget ? { budget: input.budget } : {}),
    ...(adaptive.agents ? { agents: adaptive.agents } : {}),
    iterationsThrough: last ? { n: last.n, attempt: last.attempt } : null,
    latest: latest && {
      n: latest.n,
      attempt: latest.attempt,
      settlement: latest.settlement,
      usageLimit: latest.usageLimit
    }
  }
}

/** Rebuilds the input a recorded decision saw from the loop's stored iterations and observations. */
export function decisionInputFromBasis(
  basis: LoopDecisionBasis,
  history: readonly IterationRecord[],
  observations: readonly LoopObservation[]
): AdaptiveDecisionInput {
  const { iterationsThrough, latest } = basis
  const last = iterationsThrough
    ? history.findLastIndex(
        ({ n, attempt }) => n === iterationsThrough.n && attempt === iterationsThrough.attempt
      )
    : -1
  const seen = history.slice(0, last + 1)
  const latestRecord =
    latest && seen.find(({ n, attempt }) => n === latest.n && attempt === latest.attempt)
  return {
    loop: basis.loop,
    state: basis.state,
    now: basis.now,
    hold: basis.hold,
    ...(basis.queue ? { queue: basis.queue } : {}),
    ...(basis.budget ? { budget: basis.budget } : {}),
    history: seen,
    latest:
      latest && latestRecord
        ? { ...latestRecord, settlement: latest.settlement, usageLimit: latest.usageLimit }
        : null,
    adaptive: {
      objective: basis.objective,
      observations: observations.filter(({ seq }) => seq <= basis.observationsThrough),
      currentInput: basis.currentInput,
      attemptsSince: basis.attemptsSince,
      reviewedHitsThrough: basis.reviewedHitsThrough,
      ...(basis.agents ? { agents: basis.agents } : {})
    }
  }
}
