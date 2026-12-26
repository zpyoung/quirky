import type { BudgetAmount, BudgetLimits } from '../../packages/plugin-sdk/budget-reservations'
import { DEFAULT_CONFIRM_READINGS, tradeoffMetrics } from './adaptive-objective'
import type { LoopRaceConfig } from './loop-race-config'
import type { LoopConfig } from './loop-types'

export const MICROS_PER_DOLLAR = 1_000_000
const MS_PER_MINUTE = 60_000
const MS_PER_SECOND = 1000

const LOOP_MODEL_CALL_TIMEOUT_MS = 120_000
/** The most one model call the host makes may spend. */
export const LOOP_MODEL_CALL_MAX_MICROS = 250_000
/** The most one review by a critic may spend: it uses a larger model and reads all of the work. */
export const LOOP_CRITIC_MAX_MICROS = 1_000_000
/** How long an interrupted turn may take to end, inside a required time limit. */
export const LOOP_INTERRUPT_GRACE_MS = 30_000
/** One worker, unless the loop's settings race several. */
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

/** The time and money that checking one attempt can take. */
function finalCheckNeeds({ adaptive, agents }: Pick<LoopConfig, 'adaptive' | 'agents'>): {
  activeMs: number
  costMicros: number
} {
  let activeMs = 0
  let costMicros = 0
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
        costMicros += calls * LOOP_MODEL_CALL_MAX_MICROS
        activeMs += calls * LOOP_MODEL_CALL_TIMEOUT_MS
      }
    }
  } else if (objective) {
    for (const metric of [objective.metric, ...tradeoffMetrics(objective)]) {
      const { timeoutSeconds, confirmReadings = DEFAULT_CONFIRM_READINGS } = metric
      activeMs += timeoutSeconds * MS_PER_SECOND * confirmReadings
    }
  }
  if (adaptive && agents?.critic) {
    activeMs += LOOP_MODEL_CALL_TIMEOUT_MS
    costMicros += LOOP_CRITIC_MAX_MICROS
  }
  return { activeMs, costMicros }
}

export function finalCheckTimeMs(config: Pick<LoopConfig, 'adaptive' | 'agents'>): number {
  return finalCheckNeeds(config).activeMs
}

/**
 * What one worker of a race holds: its cost share, and its time with that of checking its result.
 * The check is promised with the work, so a race never starts that couldn't be judged. The critic
 * reviews only what the loop has in its own workspace, so its time is not part of the share.
 */
export function raceWorkerShare(
  { adaptive }: Pick<LoopConfig, 'adaptive'>,
  { workerMinutes, workerCostUsd }: Pick<LoopRaceConfig, 'workerMinutes' | 'workerCostUsd'>
): { costMicros: number | null; activeMs: number } {
  return {
    // rounded to nothing it would read as no share at all
    costMicros: workerCostUsd === null ? null : Math.max(1, toMicros(workerCostUsd)),
    activeMs: wholeAmount(workerMinutes * MS_PER_MINUTE + finalCheckTimeMs({ adaptive }))
  }
}

/** An unset reserve never takes more than half a limit, so a small limit still funds work. */
function defaultReserve(need: number, limit: number): number {
  return Math.min(need, Math.floor(limit / 2))
}

export function loopBudgetTerms({
  adaptive,
  agents,
  budget,
  caps,
  race
}: Pick<LoopConfig, 'adaptive' | 'agents' | 'budget' | 'caps' | 'race'>): LoopBudgetTerms {
  const { maxIterations, maxActiveMinutes, maxCostUsd } = caps
  const activeMs =
    maxActiveMinutes === undefined ? undefined : wholeAmount(maxActiveMinutes * MS_PER_MINUTE)
  const costMicros = maxCostUsd === undefined ? undefined : toMicros(maxCostUsd)
  const strictTime = budget?.required?.includes('time') ?? false
  const needs = finalCheckNeeds({ adaptive, agents })
  const { costUsd, activeMinutes } = budget?.finalChecks ?? {}
  return {
    limits: {
      ...(costMicros === undefined ? {} : { costMicros }),
      ...(activeMs === undefined ? {} : { activeMs }),
      ...(maxIterations === undefined ? {} : { iterations: maxIterations }),
      ...(budget?.maxResets === undefined ? {} : { resets: budget.maxResets }),
      concurrency: budget?.maxConcurrency ?? race?.approaches.length ?? DEFAULT_LOOP_CONCURRENCY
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
                ? defaultReserve(needs.costMicros, costMicros)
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
