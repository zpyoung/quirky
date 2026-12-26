import { evaluationVerdictDigest, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import {
  decisionReason,
  decisionReasonSchema,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import type { EvaluationRecords, Send, StateKey } from '../records/evaluation-records'
import { freezeExperimentPlan, isLedgerCost, trialLimits, type FrozenPlan } from './experiment-plan'
import {
  CALL_WINDOW_MS,
  changeExperiment,
  EXPERIMENT_VERDICTS,
  experimentKey,
  foldOrThrow,
  isDue,
  openRun,
  PLAN_DOCUMENT,
  VERDICT_DOCUMENT,
  workerNote,
  type ExperimentRun
} from './experiment-run'
import { decideExperiment, type TrialOriginOf } from './experiment-verdict'
import { nextTrials } from './pair-admission'
import { trialOperationId } from './trial-budget'
import {
  foldTrialLedger,
  openTrialLedger,
  outstandingTrials,
  trialEvidence,
  type TrialLedger,
  type TrialOutcome
} from './trial-ledger'
import type { TrialLauncher, TrialScorer, TrialSend } from './trial-ports'
import { plannedTrial, type PlannedTrial } from './trial-schedule'
import { launchTrial, settleTrial } from './trial-settlement'

const SEND_LIFETIME_MS = 300_000

type OpenRequest = { projectKey: string; operationId: string; draft: unknown }
export type ExperimentPorts = {
  launcher: TrialLauncher
  scorer: TrialScorer
  evaluator: Actor
  /**
   * Proves per trial that its evidence was launched under a binding. Absent in the recorded
   * lane, whose verdicts therefore keep the frozen plan's recorded origin.
   */
  trialOrigin?: TrialOriginOf
  /** Runs in the transaction that saves the verdicts, once. */
  onDecided?: (verdicts: readonly EvaluationVerdict[], now: number) => void
}
type OpenedExperiment =
  | { ok: true; key: StateKey; digest: string }
  | { ok: false; reasons: DecisionReason[] }

const isOpenSend = ({ status }: Send): boolean => status !== 'closed'
const hasEnded = (send: Send): boolean => workerNote(send).endedAt !== null

/**
 * One operation ID opens at most one experiment, and a repeat gets its key. A new operation ID
 * always opens another, even for the same plan, and whatever ID the draft has: a launcher that kept
 * its receipts would otherwise answer with its old runs.
 */
export function openExperiment(
  records: EvaluationRecords,
  launcher: Pick<TrialLauncher, 'enforcesLimits' | 'nature'>,
  { projectKey, operationId, draft }: OpenRequest,
  now: number
): OpenedExperiment {
  const key = experimentKey(projectKey, operationId)
  const result = freezeExperimentPlan(
    typeof draft === 'object' && draft !== null ? { ...draft, experimentId: key.stateId } : draft
  )
  if (!result.ok) {
    return result
  }
  const { frozen } = result
  const { plan, digest } = frozen
  const refuse = (code: string, subject: string): OpenedExperiment => ({
    ok: false,
    reasons: [decisionReason(code, subject)]
  })
  return records.transaction(() => {
    const stored = records.state(key)
    if (stored !== null) {
      return stored.documentDigest === digest
        ? { ok: true, key, digest }
        : refuse('operation_conflict', operationId)
    }
    // scripted results must never pass for measured ones
    if (plan.nature !== launcher.nature) {
      return refuse('nature_mismatch', plan.nature)
    }
    if (plan.limits.bounds === 'enforced' && !launcher.enforcesLimits) {
      return refuse('bounds_not_enforced', plan.limits.bounds)
    }
    records.putDocument(projectKey, PLAN_DOCUMENT, digest, plan, now)
    records.openState(key, { documentDigest: digest, state: openTrialLedger(frozen), at: now })
    return { ok: true, key, digest }
  })
}

/** Nothing new starts after this. `advanceExperiment` then stops what is running. */
export function cancelExperiment(
  records: EvaluationRecords,
  key: StateKey,
  reason: DecisionReason,
  now: number
): TrialOutcome {
  const refuse = (code: string): TrialOutcome => ({
    ok: false,
    reasons: [decisionReason(code, key.stateId)]
  })
  if (!decisionReasonSchema.safeParse(reason).success) {
    return refuse('reason_malformed')
  }
  const opened = openRun(records, key)
  if (opened === null) {
    return refuse('experiment_unknown')
  }
  const { run } = opened
  return changeExperiment(run, now, ({ ledger, sends }) => {
    const step = foldTrialLedger(run.frozen, ledger, {
      type: 'cancel',
      operationId: null,
      reason,
      now
    })
    if (step.ledger !== ledger) {
      for (const send of sends) {
        if (send.status === 'running') {
          const status = workerNote(send).endedAt === null ? 'stopping' : 'running'
          records.moveSend(key.projectKey, send.operationId, 'running', { status, dueAt: now })
        }
      }
    }
    return { ledger: step.ledger, result: step.outcome }
  })
}

/** An omitted trial frees its place in the ledger while its worker may still run, so rows count. */
function hasFreeSlot(frozen: FrozenPlan, sends: readonly Send[], trial: PlannedTrial): boolean {
  const { experiment, perArm } = frozen.plan.limits
  const working = sends.filter((send) => isOpenSend(send) && !hasEnded(send))
  const inArm = working.filter(
    ({ subjectId }) => plannedTrial(frozen, subjectId)?.armId === trial.armId
  )
  return working.length < experiment.concurrency && inArm.length < perArm.concurrency
}

/** Reserves, dispatches and stores the next request together. Send it only after that. */
function takeNextTrial(run: ExperimentRun, now: number): TrialSend | null {
  const { records, key, frozen } = run
  const { plan, digest } = frozen
  return changeExperiment<TrialSend | null>(run, now, ({ ledger, sends }) => {
    const isHeldBack = sends.some((send) => !isOpenSend(send) && !isDue(send, now))
    const [trial] = isHeldBack ? [] : nextTrials(frozen, ledger, now)
    if (!trial || !hasFreeSlot(frozen, sends, trial)) {
      return { ledger, result: null }
    }
    const { operationId } = trial
    const { deadlineAt } = plan.limits
    const request: TrialSend = {
      operationId: `evaluations:${trialOperationId(operationId, ledger.trials[operationId].attempt)}`,
      trial,
      planDigest: digest,
      limits: trialLimits(plan),
      expiresAt: Math.min(now + SEND_LIFETIME_MS, deadlineAt ?? Infinity)
    }
    const reserved = foldOrThrow(frozen, ledger, { type: 'reserve', operationId, now })
    records.addSend({
      key,
      operationId: request.operationId,
      kind: 'trial',
      subjectId: operationId,
      request,
      at: now,
      dueAt: now + CALL_WINDOW_MS
    })
    return {
      ledger: foldOrThrow(frozen, reserved, { type: 'dispatch', operationId, now }),
      result: request
    }
  })
}

/** A late reading can still show that a success broke its limits. It can't undo a failure. */
function awaitsDecidingUsage(frozen: FrozenPlan, ledger: TrialLedger): boolean {
  const { phase, awaitedUsage } = ledger
  if (phase === 'cancelled' || awaitedUsage.length === 0) {
    return false
  }
  const isDecidedByCost = frozen.plan.metrics.some(
    ({ role, definition }) => role !== 'observed' && isLedgerCost(definition)
  )
  return trialEvidence(frozen, ledger).some(
    ({ trial, result, usage }) =>
      result !== null &&
      awaitedUsage.includes(trial.operationId) &&
      (result.status === 'completed' || (isDecidedByCost && usage.costQuality !== 'reported'))
  )
}

export function saveVerdicts(
  records: EvaluationRecords,
  projectKey: string,
  planDigest: string,
  verdicts: readonly EvaluationVerdict[],
  now: number
): void {
  const digests = verdicts.map((verdict) => {
    const verdictDigest = evaluationVerdictDigest(verdict)
    records.putDocument(projectKey, VERDICT_DOCUMENT, verdictDigest, verdict, now)
    return verdictDigest
  })
  records.putDocument(projectKey, EXPERIMENT_VERDICTS, planDigest, digests, now)
}

/** The verdicts are stored once and don't wait for a worker whose trial was left out. */
function concludeExperiment(
  run: ExperimentRun,
  {
    evaluator,
    onDecided,
    trialOrigin
  }: Pick<ExperimentPorts, 'evaluator' | 'onDecided' | 'trialOrigin'>,
  now: number
): 'waiting' | 'closed' {
  const { records, key, frozen } = run
  const { projectKey } = key
  return changeExperiment(run, now, ({ ledger: before, sends }) => {
    const ledger = foldOrThrow(frozen, before, { type: 'advance', now })
    if (
      ledger.phase === 'running' ||
      outstandingTrials(ledger).length > 0 ||
      awaitsDecidingUsage(frozen, ledger)
    ) {
      return { ledger, result: 'waiting' }
    }
    if (records.document(projectKey, EXPERIMENT_VERDICTS, frozen.digest) === null) {
      const verdicts = decideExperiment({ frozen, ledger, evaluator, decidedAt: now, trialOrigin })
      saveVerdicts(records, projectKey, frozen.digest, verdicts, now)
      onDecided?.(verdicts, now)
    }
    return sends.some(isOpenSend)
      ? { ledger, result: 'waiting' }
      : { ledger, result: 'closed', isOpen: false }
  })
}

/** Settles what is due, starts what may start, and decides when no trial is outstanding. */
export async function advanceExperiment(
  records: EvaluationRecords,
  ports: ExperimentPorts,
  key: StateKey,
  clock: { now(): number; deadline: number }
): Promise<'waiting' | 'closed'> {
  const opened = openRun(records, key)
  if (opened === null) {
    throw new Error('experiment_unknown')
  }
  if (!opened.stored.isOpen) {
    return 'closed'
  }
  const { run } = opened
  const hasTime = (): boolean => clock.now() < clock.deadline
  const due = records
    .sends(key)
    .filter((send) => isOpenSend(send) && isDue(send, clock.now()))
    .sort((left, right) => left.dueAt - right.dueAt)
  for (const { operationId } of due.filter((send) => !hasEnded(send))) {
    if (hasTime()) {
      await settleTrial(run, ports, operationId, clock)
    }
  }
  while (hasTime()) {
    const request = takeNextTrial(run, clock.now())
    if (request === null) {
      break
    }
    await launchTrial(run, ports.launcher, request, clock)
  }
  // these may wait for a day, so they come after work that is running or could run
  for (const { operationId } of due.filter(hasEnded)) {
    if (hasTime()) {
      await settleTrial(run, ports, operationId, clock)
    }
  }
  return concludeExperiment(run, ports, clock.now())
}
