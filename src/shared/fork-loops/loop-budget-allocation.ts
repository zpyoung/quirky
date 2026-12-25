import type { BudgetAmount, BudgetOutcome } from '../../packages/plugin-sdk/budget-reservations'
import type { LoopAttempt } from './loop-attempt'
import type { AllocationDecision } from './loop-budget-gate'
import type { PauseReason } from './loop-types'

const DIAGNOSIS_ATTEMPTS = 2
const LOW_VALUE_ATTEMPTS = 3
const MICROS_PER_DOLLAR = 1_000_000

export type LoopBudgetRefusal = Extract<BudgetOutcome, { ok: false }>['reason']

/** One earlier attempt in the same scope, reduced to verified facts. */
export type AllocationAttempt = {
  activity: LoopAttempt['activity']
  /** `gained` and `none` need a comparable measurement. */
  gain: 'gained' | 'none' | 'unmeasured'
  gainValue: number | null
  /** Null when nothing identifies the approach. */
  approach: string | null
  costMicros: number | null
}

type AllocationRule = AllocationDecision['rule']

export type AllocationInput = {
  /** What the reservation fold answered for this attempt; null when it was admitted. */
  refusal: LoopBudgetRefusal | null
  /** Attempts of the current scope, oldest first. */
  attempts: readonly AllocationAttempt[]
  /** How many of the latest attempts followed the last step a loop took against a stall. */
  attemptsInWindow?: number | null
  noProgress: boolean
}

function gainPerDollar({ gainValue, costMicros }: AllocationAttempt): number | null {
  return gainValue === null || costMicros === null || costMicros === 0
    ? null
    : (gainValue * MICROS_PER_DOLLAR) / costMicros
}

function isEvidence(attempt: AllocationAttempt): boolean {
  return attempt.activity === 'work' && attempt.gain !== 'unmeasured'
}

/** Unmeasured attempts and waits are skipped, so they can't break up a run of failed retries. */
function repeatsLowValueWork(evidence: readonly AllocationAttempt[]): boolean {
  const recent = evidence.slice(-LOW_VALUE_ATTEMPTS)
  const approach = recent[0]?.approach ?? null
  return (
    recent.length === LOW_VALUE_ATTEMPTS &&
    approach !== null &&
    recent.every((attempt) => attempt.gain === 'none' && attempt.approach === approach)
  )
}

/**
 * Decides whether the next attempt is worth funding. The first matching rule wins. Fold the
 * reservation first and store it only when this grants it.
 */
export function allocateAttempt({
  refusal,
  attempts,
  attemptsInWindow = null,
  noProgress
}: AllocationInput): AllocationDecision {
  const decide = (
    rule: AllocationRule,
    granted: boolean,
    explanation: string,
    value: number | null = null
  ): AllocationDecision => ({ rule, granted, explanation, gainPerDollar: value })

  if (refusal === 'final-check-reserve') {
    return decide('B2', false, 'Only the amount kept for final checks is left.')
  }
  if (refusal !== null) {
    return decide('B1', false, `The budget refused this attempt: ${refusal}.`)
  }
  if (attempts.length < DIAGNOSIS_ATTEMPTS) {
    return decide('B3', true, 'Initial diagnosis: fewer than 2 attempts so far.')
  }
  const evidence = attempts.filter(isEvidence)
  const lastMeasured = evidence.at(-1)
  if (lastMeasured?.gain === 'gained') {
    return decide(
      'B4',
      true,
      'The last measured attempt made verified progress.',
      gainPerDollar(lastMeasured)
    )
  }
  const latest = attempts.at(-1)
  if (!latest || !isEvidence(latest)) {
    return decide('B5', true, 'The last attempt was not measured, so it is not called low value.')
  }
  // an attempt from before that step says nothing about whether the step helped
  const recent = attempts.slice(
    Math.max(0, attempts.length - (attemptsInWindow ?? attempts.length))
  )
  if (repeatsLowValueWork(recent.filter(isEvidence))) {
    const finding = 'The last 3 measured attempts used one approach and gained nothing'
    return noProgress
      ? decide('B6', false, `${finding}.`)
      : decide('B6', true, `${finding}. Funded because the no-progress pause is off.`)
  }
  return decide('B7', true, 'One more attempt: nothing shows this work is low value yet.')
}

export type BudgetPause = { reason: PauseReason; detail?: string }

export const LOW_VALUE_PAUSE: BudgetPause = { reason: 'no-progress', detail: 'low-value-retries' }

/** A `cap-*` reason invites raising that cap, so it's used only where raising it would help. */
export function pauseForBudgetRefusal(
  refusal: LoopBudgetRefusal,
  dimension?: BudgetAmount
): BudgetPause {
  const cap: PauseReason = dimension === 'activeMs' ? 'cap-time' : 'cap-cost'
  switch (refusal) {
    case 'iterations-limit':
      return { reason: 'cap-iterations' }
    case 'limit-reached':
      return { reason: cap }
    case 'final-check-reserve':
      return { reason: cap, detail: refusal }
    case 'deadline-passed':
      return { reason: 'cap-time', detail: refusal }
    case 'usage-unmeasured':
    case 'resets-limit':
      return { reason: 'ask-before-next', detail: refusal }
    case 'unbounded':
      return { reason: 'ask-before-next', detail: 'bound-unavailable' }
    // With one worker, every other refusal is a bug in the caller.
    default:
      return { reason: 'crashed', detail: refusal }
  }
}
