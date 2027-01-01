import { z } from 'zod'
import { evaluationVerdictSchema, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import { sha256Schema, type DecisionReason, type Measurement } from '../evidence/evidence-records'
import type { EvaluationRecords, StoredState } from '../records/evaluation-records'
import { knownWithdrawal } from '../search/frontier-store'
import {
  EXPERIMENT,
  EXPERIMENT_VERDICTS,
  openRun,
  VERDICT_DOCUMENT,
  type ExperimentRun
} from './experiment-run'
import { experimentArms } from './experiment-plan'
import { pairedEffects, sideOf } from './paired-effects'
import { loadRecording, type RecordedStore } from './attempt-recording'
import { repairStrategyReport } from './repair-report'
import { trialEvidence } from './trial-ledger'
import { trialLedgerSchema } from './trial-ledger-schema'

// Panel messages are capped at 64 KiB, and a plan with eight candidates takes most of that.
const REASONS_SHOWN = 12

export type ReasonCount = { code: string; count: number }

function counted(reasons: readonly DecisionReason[]): ReasonCount[] {
  return [...Map.groupBy(reasons, ({ code }) => code)]
    .map(([code, all]) => ({ code, count: all.length }))
    .sort((left, right) => right.count - left.count)
}

const amount = ({ value, uncertainty, samples }: Measurement) => ({ value, uncertainty, samples })

export function storedVerdicts(records: EvaluationRecords, projectKey: string, planDigest: string) {
  return z
    .array(sha256Schema)
    .parse(records.document(projectKey, EXPERIMENT_VERDICTS, planDigest) ?? [])
    .map((digest) =>
      evaluationVerdictSchema.parse(records.document(projectKey, VERDICT_DOCUMENT, digest))
    )
}

/** Every verdict of the project. Lazy, so that finding one never reads the experiments after it. */
export function* projectVerdicts(
  records: EvaluationRecords,
  projectKey: string
): Generator<EvaluationVerdict> {
  const keys = [
    ...records.openStates(projectKey, EXPERIMENT),
    ...records.closedStates(projectKey, EXPERIMENT)
  ]
  for (const key of keys) {
    const run = openRun(records, key)?.run
    if (run) {
      yield* storedVerdicts(records, projectKey, run.frozen.digest)
    }
  }
}

/** Why a verdict stopped counting in the project after it was decided, or null. */
export const verdictWithdrawal = (
  records: EvaluationRecords,
  projectKey: string,
  { basis, candidate }: Pick<EvaluationVerdict, 'basis' | 'candidate'>
) => knownWithdrawal(records, projectKey, { basis, result: candidate })

/** What decided each candidate, and what was left out of that. Null before there is a verdict. */
export function experimentResults(
  { records, key, frozen }: ExperimentRun,
  stored: Pick<StoredState, 'state'>
) {
  const verdicts = storedVerdicts(records, key.projectKey, frozen.digest)
  if (verdicts.length === 0) {
    return null
  }
  const ledger = trialLedgerSchema.parse(stored.state)
  const evidence = trialEvidence(frozen, ledger)
  const { plan } = frozen
  const unscored = evidence.filter(({ result }) => result?.status === 'infrastructure-failed')
  return {
    startedAt: verdicts[0].startedAt,
    decidedAt: verdicts[0].decidedAt,
    unscored: unscored.length,
    candidates: verdicts.map((verdict, index) => {
      const { armId } = plan.candidates[index]
      const { omitted } = pairedEffects(frozen, ledger, evidence, armId)
      return {
        armId,
        outcome: verdict.outcome,
        withdrawal: verdictWithdrawal(records, key.projectKey, verdict),
        reasons: verdict.reasons
          .slice(0, REASONS_SHOWN)
          .map(({ code, subject }) => ({ code, subject })),
        coverage: verdict.coverage,
        unmet: verdict.candidate.constraints.flatMap(({ id, status }) =>
          status === 'passed' ? [] : [{ id, status }]
        ),
        metrics: plan.metrics.map(({ definition: { id, unit }, role }) => ({
          id,
          unit,
          role,
          baseline: amount(verdict.baseline.measurements[id]),
          candidate: amount(verdict.candidate.measurements[id]),
          relation: verdict.effects[id].relation
        })),
        leftOut: counted(omitted.flatMap(({ reasons }) => reasons))
      }
    }),
    arms: experimentArms(plan).map(({ armId }) => {
      const own = evidence.filter(({ trial }) => trial.armId === armId)
      const ended = (status: string) => own.filter(({ result }) => result?.status === status).length
      return {
        armId,
        planned: own.length,
        scored: ended('completed'),
        /** Of time or of cost. Both count as a failure. */
        overLimit: ended('timeout'),
        unscored: ended('infrastructure-failed'),
        missing: own.filter(({ result }) => result === null).length
      }
    })
  }
}

/** For arms with a repair strategy. Nobody labelled the stalls, so no reset is called good or bad. */
export function repairResults(
  store: RecordedStore,
  experimentId: string,
  { frozen }: ExperimentRun,
  stored: Pick<StoredState, 'state'>
) {
  if (frozen.plan.baseline.strategy === null) {
    return []
  }
  const evidence = trialEvidence(frozen, trialLedgerSchema.parse(stored.state))
  const trials = evidence.flatMap((own) => {
    const { trial, result } = own
    const repair = loadRecording(store, experimentId, trial.ordinal)?.repair
    // An attempt that the comparison leaves out can't show here that its setup solved a case.
    const isLeftOut = sideOf(frozen, own).problems.length > 0
    const outcome = isLeftOut ? null : (result?.measurements['hidden-tests-passed']?.value ?? null)
    return repair
      ? [
          {
            operationId: trial.operationId,
            armId: trial.armId,
            ...repair,
            verifiedCorrect: outcome === null ? null : outcome === 1 && result?.status !== 'timeout'
          }
        ]
      : []
  })
  return repairStrategyReport(frozen, trials, []).map(({ armId, solvedAlone }) => {
    const own = trials.filter((trial) => trial.armId === armId)
    return {
      armId,
      solvedAlone,
      reported: own.length,
      failedChecks: own.reduce((sum, trial) => sum + trial.failedChecks, 0),
      resets: own.reduce((sum, trial) => sum + trial.resetSteps.length, 0)
    }
  })
}
