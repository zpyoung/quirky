import { z } from 'zod'
import type {
  BudgetOperation,
  BudgetOperationState
} from '../../packages/plugin-sdk/budget-reservations'
import { agentUsageQualitySchema } from '../plugins/agent-usage'

const CountSchema = z.number().int().nonnegative()
const AmountSchema = z.number().nonnegative()
const UsedOfSchema = z.object({ used: CountSchema, limit: CountSchema.nullable() }).strict()

/** Null is unknown, never zero. `limit` null means none is set. */
const LoopBudgetAmountSchema = z
  .object({
    spent: AmountSchema.nullable(),
    held: AmountSchema.nullable(),
    limit: AmountSchema.nullable(),
    remaining: z.number().nullable(),
    /** Some usage wasn't measured, so the true remainder can only be lower. */
    remainingIsUpperBound: z.boolean()
  })
  .strict()
export type LoopBudgetAmount = z.infer<typeof LoopBudgetAmountSchema>

export const LOOP_UNMEASURED_LIMIT = 20

/** An operation whose usage nobody could measure. Work waits until its owner accepts it. */
const LoopUnmeasuredOperationSchema = z
  .object({
    operationId: z.string(),
    kind: z.string(),
    n: CountSchema.nullable(),
    attempt: CountSchema.nullable()
  })
  .strict()

export const LoopBudgetSummarySchema = z
  .object({
    costMicros: LoopBudgetAmountSchema,
    activeMs: LoopBudgetAmountSchema,
    /** Pacing, limit resets and waiting on people. Never charged to active time. */
    externalWaitMs: AmountSchema,
    iterations: UsedOfSchema,
    resets: UsedOfSchema,
    concurrency: UsedOfSchema,
    quality: z.union([agentUsageQualitySchema, z.literal('none')]),
    counts: z
      .object({
        reported: CountSchema,
        estimated: CountSchema,
        partial: CountSchema,
        unavailable: CountSchema
      })
      .strict(),
    /** Part of the spend its owner entered instead of a measurement. */
    assumedMicros: AmountSchema,
    /** When each limit that is set stops work. */
    enforcement: z.array(
      z
        .object({
          limit: z.enum(['iterations', 'time', 'cost', 'resets', 'concurrency']),
          when: z.enum(['before-dispatch', 'between-turns', 'in-flight'])
        })
        .strict()
    ),
    unmeasured: z.array(LoopUnmeasuredOperationSchema).max(LOOP_UNMEASURED_LIMIT)
  })
  .strict()
export type LoopBudgetSummary = z.infer<typeof LoopBudgetSummarySchema>

export type LoopBudgetOperationView = {
  operationId: string
  kind: BudgetOperation['kind']
  state: BudgetOperationState
  n: number | null
  attempt: number | null
  costMicros: number | null
  quality: z.infer<typeof agentUsageQualitySchema>
  activeMs: number | null
  heldMicros: number | null
  /** Why the allowance paid for it, in one line. */
  explanation: string | null
  at: number
}

/** A limit change or accepted usage, with who asked for it. */
export type LoopBudgetEventView = {
  at: number
  kind: 'granted' | 'refused'
  /** Such as `raised cost limit from $5.00 to $10.00`; never text from a prompt or a worker. */
  detail: string
  by: 'local-cli' | 'desktop' | 'paired-device' | 'avatar' | 'host' | 'unknown'
}

/** Agents that the loop's agents started through Quirky, which the loop pays for. */
export type LoopNestedReport = {
  /** Still at work, so what they have cost is a minimum. */
  working: number
  /** Nobody can say whether these still run. */
  unverified: number
  /** By operation ID. */
  agents: Record<string, { agent: string; startedAs: 'pipeline-stage' | 'chat' | 'terminal' }>
}

export type LoopBudgetReport = {
  version: 1
  summary: LoopBudgetSummary
  /** Newest first. */
  operations: LoopBudgetOperationView[]
  omittedOperations: number
  events: LoopBudgetEventView[]
  /** Only from a host that counts such agents. */
  nestedWork?: LoopNestedReport
}
