import { z } from 'zod'
import { isTuiAgent } from '../tui-agent-config'
import type { AdaptiveLoopConfig } from './adaptive-objective'
import { LOOP_ATTEMPT_REPORT_LIMIT, type LoopAttemptReport } from './loop-attempt-report'
import type { LoopBudgetReport } from './loop-budget-report'
import type { LoopCaps, LoopSnapshot } from './loop-types'

/** Methods beside `LOOPS_CHANNELS`; each needs the capability named with it. */
export const ADAPTIVE_LOOP_CHANNELS = {
  /** `loops.budget.v1` */
  budget: 'loops:budget',
  /** `loops.budget.v1` */
  acceptUnmeasured: 'loops:acceptUnmeasured',
  /** `loops.attempts.v1` */
  attempts: 'loops:attempts',
  /** `loops.decisions.v1` */
  decide: 'loops:decide',
  /** `loops.objective-draft.v1` */
  draftObjective: 'loops:draftObjective'
} as const

export const LOOP_DRAFT_PROMPT_LIMIT = 20_000

const LoopIdSchema = z.string().min(1)

export const LoopBudgetParamsSchema = z.object({ loopId: LoopIdSchema }).strict()

export const LoopAttemptsParamsSchema = z
  .object({
    loopId: LoopIdSchema,
    limit: z.number().int().min(1).max(LOOP_ATTEMPT_REPORT_LIMIT).optional()
  })
  .strict()

export const LoopAcceptUnmeasuredParamsSchema = z
  .object({
    loopId: LoopIdSchema,
    operationId: z.string().min(1),
    /** Omitted leaves the amount unknown; the loop then refuses it when a cap needs one. */
    assumedCostUsd: z.number().nonnegative().optional(),
    assumedActiveMinutes: z.number().nonnegative().optional()
  })
  .strict()
export type LoopAcceptUnmeasuredParams = z.infer<typeof LoopAcceptUnmeasuredParamsSchema>

export const LoopDecideParamsSchema = z
  .object({
    loopId: LoopIdSchema,
    decisionId: z.string().min(1),
    answer: z.enum(['approve', 'decline'])
  })
  .strict()
export type LoopDecideParams = z.infer<typeof LoopDecideParamsSchema>

export const LoopDraftObjectiveParamsSchema = z
  .object({
    worktreeId: z.string().min(1),
    agent: z.string().refine(isTuiAgent),
    prompt: z.string().min(1).max(LOOP_DRAFT_PROMPT_LIMIT)
  })
  .strict()
export type LoopDraftObjectiveParams = z.infer<typeof LoopDraftObjectiveParamsSchema>

/** A suggestion to edit. Nothing in it applies, or runs, until a person starts the loop. */
export type LoopObjectiveDraft =
  | {
      ok: true
      adaptive: AdaptiveLoopConfig
      caps: LoopCaps
      /** Settings the reply left out or got wrong, so the form can say so. */
      notSuggested: string[]
    }
  | { ok: false; reason: 'evaluator-unavailable' | 'evaluator-failed' | 'unusable-reply' }

export type AdaptiveLoopApi = {
  budget: (loopId: string) => Promise<LoopBudgetReport>
  acceptUnmeasured: (params: LoopAcceptUnmeasuredParams) => Promise<LoopSnapshot>
  attempts: (loopId: string, opts?: { limit?: number }) => Promise<LoopAttemptReport>
  decide: (params: LoopDecideParams) => Promise<LoopSnapshot>
  draftObjective: (params: LoopDraftObjectiveParams) => Promise<LoopObjectiveDraft>
}
