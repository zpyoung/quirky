import { readAttemptHistory, type AttemptHistory } from '@quirky/plugin-sdk/attempt-history'
import type { BudgetRefusal } from '@quirky/plugin-sdk/budget-reservations'
import { z } from 'zod'
import {
  decisionReason,
  sha256Schema,
  tokenSchema,
  type DecisionReason
} from '../evidence/evidence-records'

export type RepairStrategy = 'persistent' | 'fresh' | 'adaptive'

export type RefereeAnswer =
  | { status: 'not-asked' }
  | { status: 'failed' }
  | { status: 'answered'; recommendsReset: boolean }

export type RepairDecision = {
  action: 'finish' | 'continue' | 'ask-referee' | 'reset' | 'stop'
  reasons: DecisionReason[]
}

const decide = (action: RepairDecision['action'], code: string): RepairDecision => ({
  action,
  reasons: [decisionReason(code)]
})

/**
 * What an arm does after a check. It takes no labels or scores, so an evaluator's knowledge can't
 * steer it.
 */
export function nextRepairAction(input: {
  strategy: RepairStrategy
  repairs: number
  maximumRepairs: number
  /** Null when the check gave no answer. */
  checksPassed: boolean | null
  refusal: BudgetRefusal | null
  referee: RefereeAnswer
  resetPermitted: boolean
}): RepairDecision {
  const { strategy, checksPassed, refusal, referee, resetPermitted } = input
  if (checksPassed === true) {
    return decide('finish', 'checks_passed')
  }
  if (refusal !== null) {
    return decide('stop', `budget_${refusal.replaceAll('-', '_')}`)
  }
  if (input.repairs >= input.maximumRepairs) {
    return decide('stop', 'repairs_exhausted')
  }
  if (checksPassed === null) {
    return decide('stop', 'checks_unknown')
  }
  switch (strategy) {
    case 'persistent':
      return decide('continue', 'persistent_strategy')
    case 'fresh':
      // continuing the old session here would turn this arm into the persistent one
      return resetPermitted
        ? decide('reset', 'fresh_strategy')
        : decide('stop', 'reset_not_permitted')
    case 'adaptive':
      return referee.status === 'not-asked'
        ? decide('ask-referee', 'referee_not_asked')
        : referee.status === 'failed'
          ? decide('continue', 'referee_failed')
          : !referee.recommendsReset
            ? decide('continue', 'referee_advised_continuing')
            : resetPermitted
              ? decide('reset', 'referee_advised_reset')
              : decide('continue', 'reset_not_permitted')
  }
}

export const repairStateSchema = z.strictObject({
  implementationDigest: sha256Schema,
  requirementsDigest: sha256Schema,
  instructionsDigest: sha256Schema,
  failures: z.array(
    z.strictObject({
      id: tokenSchema,
      digest: sha256Schema,
      /** Confirmed by an independent check instead of reported by the worker. */
      verified: z.boolean(),
      /** False for a hidden check, which must not reach the new session. */
      workerVisible: z.boolean()
    })
  )
})

/** The four things a fresh session may start from. */
export const resetHandoffSchema = z.strictObject({
  implementationDigest: sha256Schema,
  requirementsDigest: sha256Schema,
  instructionsDigest: sha256Schema,
  failures: z.array(z.strictObject({ id: tokenSchema, digest: sha256Schema }))
})

export type RepairState = z.infer<typeof repairStateSchema>

/** A reset changes the context and nothing else. */
export function resetHandoffProblems(before: RepairState, after: unknown): DecisionReason[] {
  const parsed = resetHandoffSchema.safeParse(after)
  if (!parsed.success) {
    return parsed.error.issues.flatMap((issue) =>
      issue.code === 'unrecognized_keys'
        ? issue.keys.map((key) => decisionReason('handoff_input_not_allowed', key))
        : [decisionReason('handoff_malformed', issue.path.join('.'))]
    )
  }
  const handoff = parsed.data
  return [
    ...(
      [
        ['implementationDigest', 'implementation_changed'],
        ['requirementsDigest', 'requirements_changed'],
        ['instructionsDigest', 'instructions_changed']
      ] as const
    ).flatMap(([key, code]) => (before[key] === handoff[key] ? [] : [decisionReason(code)])),
    ...handoff.failures.flatMap(({ id, digest }) => {
      const known = before.failures.find((entry) => entry.id === id && entry.digest === digest)
      return !known?.verified
        ? [decisionReason('failure_not_verified', id)]
        : known.workerVisible
          ? []
          : [decisionReason('failure_is_hidden', id)]
    }),
    // a new session that isn't told what failed starts with less than the other arms have
    ...before.failures
      .filter(
        ({ id, digest, verified, workerVisible }) =>
          verified &&
          workerVisible &&
          !handoff.failures.some((entry) => entry.id === id && entry.digest === digest)
      )
      .map(({ id }) => decisionReason('failure_left_out', id))
  ]
}

export type RefereeSignals = {
  repairs: number
  maximumRepairs: number
  remainingMicros: number | null
  remainingMs: number | null
  visibleChecks: { id: string; status: 'passed' | 'failed' | 'unknown' }[]
  /** Null when it can't be read, never an empty history. */
  history: AttemptHistory | null
}

/** Copies the signals a live run would show, so nothing else an evaluator holds can come along. */
export function refereeSignals(
  progress: Omit<RefereeSignals, 'history' | 'visibleChecks'> & {
    checks: readonly {
      id: string
      status: 'passed' | 'failed' | 'unknown'
      workerVisible: boolean
    }[]
    history: unknown
  }
): RefereeSignals {
  const { repairs, maximumRepairs, remainingMicros, remainingMs, checks, history } = progress
  return {
    repairs,
    maximumRepairs,
    remainingMicros,
    remainingMs,
    visibleChecks: checks
      .filter(({ workerVisible }) => workerVisible)
      .map(({ id, status }) => ({ id, status })),
    history: readAttemptHistory(history).history
  }
}
