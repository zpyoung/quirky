import type { BudgetAmount, BudgetLimits } from '../../packages/plugin-sdk/budget-reservations'
import {
  DEFAULT_CONFIRM_READINGS,
  tradeoffMetrics,
  type AdaptiveLoopConfig
} from './adaptive-objective'
import type { LoopConfig } from './loop-types'

export const MICROS_PER_DOLLAR = 1_000_000
const MS_PER_MINUTE = 60_000
const MS_PER_SECOND = 1000

const LOOP_MODEL_CALL_TIMEOUT_MS = 120_000
/** The most one model call the host makes may spend. */
export const LOOP_MODEL_CALL_MAX_MICROS = 250_000
/** How long an interrupted turn may take to end, inside a required time limit. */
export const LOOP_INTERRUPT_GRACE_MS = 30_000
/** One worker, until a loop can run several. */
const DEFAULT_LOOP_CONCURRENCY = 1

/** An amount the ledger can store. Anything larger is far beyond every limit, so it only clamps. */
function wholeAmount(amount: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, Math.round(amount))
}

export function toMicros(costUsd: number): number {
  return wholeAmount(costUsd * MICROS_PER_DOLLAR)
}

/** What the SDK's ledger enforces, always read from the loop's settings and never stored. */
type LoopBudgetTerms = {
  limits: BudgetLimits & { concurrency: number }
  strict: BudgetAmount[]
  finalReserve: { costMicros?: number; activeMs?: number }
}

/** The time and model calls that checking one attempt can take. */
function finalCheckNeeds(adaptive: AdaptiveLoopConfig | undefined): {
  activeMs: number
  modelCalls: number
} {
  let activeMs = 0
  let modelCalls = 0
  const { objective, constraints = [] } = adaptive ?? {}
  for (const { probe } of constraints) {
    activeMs += probe.timeoutSeconds * MS_PER_SECOND
  }
  if (objective?.kind === 'complete') {
    for (const { probe } of objective.signals) {
      if (probe.kind === 'command') {
        activeMs += probe.timeoutSeconds * MS_PER_SECOND
      } else {
        const calls = probe.kind === 'rubric' ? probe.rubric.maxSamples : 1
        modelCalls += calls
        activeMs += calls * LOOP_MODEL_CALL_TIMEOUT_MS
      }
    }
  } else if (objective) {
    for (const metric of [objective.metric, ...tradeoffMetrics(objective)]) {
      const { timeoutSeconds, confirmReadings = DEFAULT_CONFIRM_READINGS } = metric
      activeMs += timeoutSeconds * MS_PER_SECOND * confirmReadings
    }
  }
  return { activeMs, modelCalls }
}

export function finalCheckTimeMs(config: Pick<LoopConfig, 'adaptive'>): number {
  return finalCheckNeeds(config.adaptive).activeMs
}

/** An unset reserve never takes more than half a limit, so a small limit still funds work. */
function defaultReserve(need: number, limit: number): number {
  return Math.min(need, Math.floor(limit / 2))
}

export function loopBudgetTerms({
  adaptive,
  budget,
  caps
}: Pick<LoopConfig, 'adaptive' | 'budget' | 'caps'>): LoopBudgetTerms {
  const { maxIterations, maxActiveMinutes, maxCostUsd } = caps
  const activeMs =
    maxActiveMinutes === undefined ? undefined : wholeAmount(maxActiveMinutes * MS_PER_MINUTE)
  const costMicros = maxCostUsd === undefined ? undefined : toMicros(maxCostUsd)
  const strictTime = budget?.required?.includes('time') ?? false
  const needs = finalCheckNeeds(adaptive)
  const { costUsd, activeMinutes } = budget?.finalChecks ?? {}
  return {
    limits: {
      ...(costMicros === undefined ? {} : { costMicros }),
      ...(activeMs === undefined ? {} : { activeMs }),
      ...(maxIterations === undefined ? {} : { iterations: maxIterations }),
      ...(budget?.maxResets === undefined ? {} : { resets: budget.maxResets }),
      concurrency: budget?.maxConcurrency ?? DEFAULT_LOOP_CONCURRENCY
    },
    strict: [
      ...(budget?.required?.includes('cost') ? (['costMicros'] as const) : []),
      ...(strictTime ? (['activeMs'] as const) : [])
    ],
    finalReserve: {
      ...(costMicros === undefined
        ? {}
        : {
            costMicros:
              costUsd === undefined
                ? defaultReserve(needs.modelCalls * LOOP_MODEL_CALL_MAX_MICROS, costMicros)
                : toMicros(costUsd)
          }),
      ...(activeMs === undefined
        ? {}
        : {
            activeMs:
              activeMinutes !== undefined
                ? wholeAmount(activeMinutes * MS_PER_MINUTE)
                : strictTime
                  ? needs.activeMs
                  : defaultReserve(needs.activeMs, activeMs)
          })
    }
  }
}
