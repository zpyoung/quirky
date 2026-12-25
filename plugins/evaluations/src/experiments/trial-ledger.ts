import {
  summarizeBudget,
  type BudgetEvent,
  type BudgetQuality,
  type BudgetState,
  type BudgetSummary
} from '@quirky/plugin-sdk/budget-reservations'
import type { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import type { FrozenPlan } from './experiment-plan'
import { nextTrials } from './pair-admission'
import {
  bindOwnUsage,
  foldBudgetEvents,
  openExperimentBudget,
  trialOperation,
  trialOperationId,
  trialUsage
} from './trial-budget'
import type { trialLedgerSchema } from './trial-ledger-schema'
import {
  brokenTrialLimit,
  limitedResult,
  trialResultProblems,
  trialResultSchema,
  type TrialEvidence
} from './trial-result'
import { buildTrialSchedule, plannedTrial, type PlannedTrial } from './trial-schedule'
import {
  cancelUnsent,
  currentOperation,
  returnToLine,
  settlePhase,
  stopViolatingArm,
  withTrial
} from './trial-stopping'

export type TrialLedger = z.infer<typeof trialLedgerSchema>
export type TrialEntry = TrialLedger['trials'][string]
export type TrialState = TrialEntry['state']

type UsageReading = {
  /** The trial's own running total. Null is unknown. */
  cumulativeMicros: number | null
  quality: BudgetQuality
  activeMs: number | null
}

export type TrialEvent = { now: number } & (
  | { type: 'reserve' | 'not-sent'; operationId: string }
  /** Send the trial only when the answer is `ok`. */
  | { type: 'dispatch'; operationId: string }
  /** `final` says the worker has ended, which frees its slot before the checks run. */
  | ({ type: 'usage'; operationId: string; final: boolean } & UsageReading)
  /** While awaited, what it holds doesn't end the experiment before its deadline. */
  | { type: 'await-usage'; operationId: string; isAwaited: boolean }
  | { type: 'record'; result: unknown }
  | { type: 'omit'; operationId: string; reason: DecisionReason }
  /** Reserves and dispatches an independent check. Run it only when the answer is `ok`. */
  | {
      type: 'reserve-check'
      checkId: string
      operationId: string
      bound: { costMicros: number; activeMs: number }
    }
  | ({ type: 'settle-check'; checkId: string } & UsageReading)
  /** A null operation cancels the whole experiment. */
  | { type: 'cancel'; operationId: string | null; reason: DecisionReason }
  /** Ends an idle experiment whose limits or deadline allow no other pair. */
  | { type: 'advance' }
)

export type TrialOutcome = { ok: true; replayed?: true } | { ok: false; reasons: DecisionReason[] }

type Step = { ledger: TrialLedger; outcome: TrialOutcome }

const accept = (ledger: TrialLedger): Step => ({ ledger, outcome: { ok: true } })
const replay = (ledger: TrialLedger): Step => ({ ledger, outcome: { ok: true, replayed: true } })
const refuse = (ledger: TrialLedger, code: string, subject: string | null = null): Step => ({
  ledger,
  outcome: { ok: false, reasons: [decisionReason(code, subject)] }
})

export function openTrialLedger(frozen: FrozenPlan): TrialLedger {
  return {
    version: 1,
    planDigest: frozen.digest,
    phase: 'running',
    startedAt: null,
    trials: Object.fromEntries(
      buildTrialSchedule(frozen).map(({ operationId }) => [
        operationId,
        { state: 'planned', attempt: 1, result: null, reason: null }
      ])
    ),
    stoppedArms: {},
    awaitedUsage: [],
    budget: openExperimentBudget(frozen.plan)
  }
}

function applyBudget(
  ledger: TrialLedger,
  events: readonly BudgetEvent[],
  next: (budget: BudgetState) => TrialLedger
): Step {
  const { budget, refusal } = foldBudgetEvents(ledger.budget, events)
  return refusal
    ? refuse(ledger, refusal.reason.replaceAll('-', '_'), refusal.allowanceId)
    : accept(next(budget))
}

/** Ends an operation whose worker stopped without a final reading. Its bound stays held. */
function closeUnmeasured(ledger: TrialLedger, operationId: string): BudgetEvent[] {
  const opId = currentOperation(ledger, operationId)
  return ledger.budget.operations[opId].state === 'dispatched'
    ? [{ type: 'finish', opId, quality: 'unavailable', activeMs: null }]
    : []
}

function markNotSent(frozen: FrozenPlan, ledger: TrialLedger, trial: PlannedTrial): Step {
  const { operationId } = trial
  const { state, attempt } = ledger.trials[operationId]
  if (state !== 'dispatched') {
    return refuse(ledger, 'trial_not_dispatched', operationId)
  }
  const opId = trialOperationId(operationId, attempt)
  if (ledger.budget.operations[opId].state !== 'dispatched') {
    return refuse(ledger, 'trial_already_ended', operationId)
  }
  const { costMicros } = trialUsage(ledger.budget, frozen.plan.experimentId, operationId, attempt)
  if ((costMicros ?? 0) > 0) {
    return refuse(ledger, 'trial_was_charged', operationId)
  }
  return applyBudget(ledger, [{ type: 'release', opId, proof: 'not-sent' }], (budget) =>
    returnToLine(frozen, ledger, trial, budget)
  )
}

function measure(opId: string, reading: UsageReading, final: boolean): BudgetEvent[] {
  const { cumulativeMicros, quality, activeMs } = reading
  return [
    { type: 'observe', sourceKey: opId, opId, cumulativeMicros, quality, final },
    ...(final ? [{ type: 'finish' as const, opId, quality, activeMs }] : [])
  ]
}

function applyTrialEvent(
  frozen: FrozenPlan,
  ledger: TrialLedger,
  trial: PlannedTrial,
  event: Extract<
    TrialEvent,
    {
      type: 'reserve' | 'dispatch' | 'not-sent' | 'usage' | 'await-usage' | 'omit' | 'reserve-check'
    }
  >
): Step {
  const { operationId } = trial
  const { state, attempt, reason } = ledger.trials[operationId]
  const opId = trialOperationId(operationId, attempt)
  switch (event.type) {
    case 'reserve': {
      if (state !== 'planned') {
        return state === 'reserved' ? replay(ledger) : refuse(ledger, 'trial_not_planned', state)
      }
      const step = applyBudget(
        ledger,
        [{ type: 'reserve', operation: trialOperation(frozen, trial, attempt), now: event.now }],
        (budget) => withTrial(ledger, operationId, { state: 'reserved' }, budget)
      )
      return step.outcome.ok && !nextTrials(frozen, ledger, event.now).includes(trial)
        ? refuse(ledger, 'pair_not_open', trial.blockId)
        : step
    }
    case 'dispatch': {
      if (state !== 'reserved') {
        return refuse(ledger, state === 'dispatched' ? 'already_dispatched' : 'trial_not_reserved')
      }
      const step = applyBudget(
        ledger,
        [{ type: 'dispatch', opId, now: event.now }, bindOwnUsage(opId)],
        (budget) => ({
          ...withTrial(ledger, operationId, { state: 'dispatched' }, budget),
          startedAt: ledger.startedAt ?? event.now
        })
      )
      if (step.outcome.ok) {
        return step
      }
      const { budget } = foldBudgetEvents(ledger.budget, [{ type: 'release', opId }])
      return { ...step, ledger: returnToLine(frozen, ledger, trial, budget) }
    }
    case 'not-sent':
      return markNotSent(frozen, ledger, trial)
    case 'usage': {
      if (!Object.hasOwn(ledger.budget.operations, opId)) {
        return refuse(ledger, 'trial_not_dispatched', operationId)
      }
      const step = applyBudget(ledger, measure(opId, event, event.final), (budget) => ({
        ...ledger,
        budget
      }))
      return step.outcome.ok && step.ledger.budget === ledger.budget ? replay(ledger) : step
    }
    case 'await-usage': {
      const { awaitedUsage } = ledger
      return awaitedUsage.includes(operationId) === event.isAwaited
        ? replay(ledger)
        : accept({
            ...ledger,
            awaitedUsage: event.isAwaited
              ? [...awaitedUsage, operationId]
              : awaitedUsage.filter((id) => id !== operationId)
          })
    }
    case 'omit':
      if (state === 'omitted') {
        return canonicalDigest('reason', reason) === canonicalDigest('reason', event.reason)
          ? replay(ledger)
          : refuse(ledger, 'omission_conflict', operationId)
      }
      return state === 'dispatched'
        ? applyBudget(ledger, closeUnmeasured(ledger, operationId), (budget) =>
            withTrial(ledger, operationId, { state: 'omitted', reason: event.reason }, budget)
          )
        : refuse(ledger, 'trial_not_dispatched', operationId)
    case 'reserve-check':
      return startCheck(frozen, ledger, opId, event)
  }
}

const checkOperationId = (checkId: string): string => `check:${checkId}`

function startCheck(
  { plan, digest }: FrozenPlan,
  ledger: TrialLedger,
  round: string,
  { checkId, bound, now }: Extract<TrialEvent, { type: 'reserve-check' }>
): Step {
  const opId = checkOperationId(checkId)
  if (Object.hasOwn(ledger.budget.operations, opId)) {
    return refuse(ledger, 'check_already_started', checkId)
  }
  if (ledger.phase === 'cancelled') {
    return refuse(ledger, 'experiment_ended', ledger.phase)
  }
  const { bounds } = plan.limits
  return applyBudget(
    ledger,
    [
      {
        type: 'reserve',
        now,
        operation: {
          opId,
          digest: canonicalDigest('check-request', [digest, checkId, round]),
          allowanceId: plan.experimentId,
          kind: 'evaluator',
          pool: 'final',
          round,
          slots: 1,
          uses: {},
          metered: true,
          bound,
          boundKind: { costMicros: bounds, activeMs: bounds }
        }
      },
      { type: 'dispatch', opId, now },
      bindOwnUsage(opId)
    ],
    (budget) => ({ ...ledger, budget })
  )
}

function recordResult(frozen: FrozenPlan, ledger: TrialLedger, value: unknown): Step {
  const parsed = trialResultSchema.safeParse(value)
  if (!parsed.success) {
    return refuse(ledger, 'result_malformed', parsed.error.issues[0].path.join('.'))
  }
  const result = parsed.data
  const trial = plannedTrial(frozen, result.operationId)
  if (trial === null) {
    return refuse(ledger, 'trial_unknown', result.operationId)
  }
  const { operationId } = trial
  const entry = ledger.trials[operationId]
  if (entry.state === 'recorded') {
    return canonicalDigest('result', entry.result) === canonicalDigest('result', result)
      ? replay(ledger)
      : refuse(ledger, 'result_conflict', operationId)
  }
  return entry.state === 'dispatched'
    ? applyBudget(ledger, closeUnmeasured(ledger, operationId), (budget) =>
        stopViolatingArm(
          frozen,
          withTrial(ledger, operationId, { state: 'recorded', result }, budget),
          trial.armId
        )
      )
    : refuse(ledger, 'trial_not_dispatched', operationId)
}

function cancel(
  ledger: TrialLedger,
  { operationId, reason }: Extract<TrialEvent, { type: 'cancel' }>
): Step {
  if (operationId !== null) {
    if (!Object.hasOwn(ledger.trials, operationId)) {
      return refuse(ledger, 'trial_unknown', operationId)
    }
    const { state } = ledger.trials[operationId]
    return state === 'cancelled'
      ? replay(ledger)
      : state === 'planned' || state === 'reserved'
        ? accept(cancelUnsent(ledger, [operationId], reason))
        : refuse(ledger, 'trial_already_sent', operationId)
  }
  return ledger.phase === 'running'
    ? accept({ ...cancelUnsent(ledger, Object.keys(ledger.trials), reason), phase: 'cancelled' })
    : ledger.phase === 'cancelled'
      ? replay(ledger)
      : refuse(ledger, 'experiment_ended', ledger.phase)
}

function applyEvent(frozen: FrozenPlan, ledger: TrialLedger, event: TrialEvent): Step {
  switch (event.type) {
    case 'record':
      return recordResult(frozen, ledger, event.result)
    case 'cancel':
      return cancel(ledger, event)
    case 'advance':
      return accept(ledger)
    case 'settle-check':
      return applyBudget(
        ledger,
        measure(checkOperationId(event.checkId), event, true),
        (budget) => ({ ...ledger, budget })
      )
    default: {
      const trial = plannedTrial(frozen, event.operationId)
      return trial === null
        ? refuse(ledger, 'trial_unknown', event.operationId)
        : applyTrialEvent(frozen, ledger, trial, event)
    }
  }
}

/**
 * A refused event returns the same ledger, except that a refused `dispatch` puts its trial back in
 * line, because the hold it was based on no longer fits.
 */
export function foldTrialLedger(
  frozen: FrozenPlan,
  ledger: TrialLedger,
  event: TrialEvent
): { ledger: TrialLedger; outcome: TrialOutcome } {
  if (ledger.planDigest !== frozen.digest) {
    return refuse(ledger, 'plan_mismatch', frozen.plan.experimentId)
  }
  const step = applyEvent(frozen, ledger, event)
  return step.ledger === ledger && event.type !== 'advance'
    ? step
    : { ...step, ledger: settlePhase(frozen, step.ledger, event.now) }
}

/** Sent trials without a result or omission. An omitted one may still be running too. */
export function outstandingTrials({ trials }: TrialLedger): string[] {
  return Object.keys(trials).filter((operationId) => trials[operationId].state === 'dispatched')
}

export function experimentUsage(ledger: TrialLedger): BudgetSummary | null {
  const root = Object.values(ledger.budget.allowances).find(({ parentId }) => parentId === null)
  return root ? summarizeBudget(ledger.budget, root.id) : null
}

/** What the evaluator may conclude from, one entry per planned trial. */
export function trialEvidence(frozen: FrozenPlan, ledger: TrialLedger): TrialEvidence[] {
  return buildTrialSchedule(frozen).map((trial) => {
    const { state, attempt, result: recorded, reason } = ledger.trials[trial.operationId]
    const { experimentId } = frozen.plan
    const usage = trialUsage(ledger.budget, experimentId, trial.operationId, attempt)
    // an overrun that nobody saw while the trial ran counts like one that was stopped
    const result = recorded && limitedResult(recorded, brokenTrialLimit(frozen.plan, usage))
    const reasons =
      result !== null
        ? trialResultProblems(frozen, trial, result)
        : [reason ?? decisionReason('trial_pending', state)]
    return { trial, result, reasons, usage }
  })
}
