import { isCompleteQuality, type BudgetQuality } from '@quirky/plugin-sdk/budget-reservations'
import { z } from 'zod'
import { armResultSchema } from '../evidence/evaluation-verdict'
import {
  decisionReason,
  epochMsSchema,
  evidenceRefSchema,
  measuredValueSchema,
  sha256Schema,
  tokenSchema,
  type DecisionReason
} from '../evidence/evidence-records'
import type { FrozenPlan } from './experiment-plan'
import type { PlannedTrial } from './trial-schedule'

export const trialResultSchema = z
  .strictObject({
    version: z.literal(1),
    operationId: tokenSchema,
    planDigest: sha256Schema,
    /** `failed` is the worker's failure. `infrastructure-failed` says nothing about the arm. */
    status: z.enum(['completed', 'timeout', 'failed', 'infrastructure-failed', 'cancelled']),
    /** What the trial really started from. */
    inputDigest: sha256Schema,
    handoffDigest: sha256Schema.nullable(),
    isolatedSession: z.boolean(),
    runtime: z.strictObject({
      environment: sha256Schema.nullable(),
      providers: sha256Schema.nullable()
    }),
    measurements: z.record(tokenSchema, measuredValueSchema),
    constraints: armResultSchema.shape.constraints.max(64),
    evidence: z.array(evidenceRefSchema).max(64),
    failureReason: tokenSchema.nullable(),
    interventionMs: z.number().int().nonnegative().nullable(),
    repairs: z.number().int().nonnegative().nullable(),
    finishedAt: epochMsSchema
  })
  .refine(
    ({ status, failureReason }) => (status === 'completed') === (failureReason === null),
    'failure_reason_mismatch'
  )
  .refine(({ measurements }) => Object.keys(measurements).length <= 64, 'too_many_measurements')

export type TrialResult = z.infer<typeof trialResultSchema>

/** What the ledger charged for every attempt at one trial. A null amount is unknown, never zero. */
export type TrialUsage = {
  costMicros: number | null
  costQuality: BudgetQuality
  elapsedMs: number | null
}

type TrialLimit = 'time_limit' | 'cost_limit'
type AttemptLimits = {
  trialTimeoutMs: number
  limits: { perTrial: { costMicros: number } }
}

/** An amount equal to the time limit breaks it, one equal to the cost limit doesn't. */
export function brokenTrialLimit(
  { trialTimeoutMs, limits }: AttemptLimits,
  { elapsedMs, costMicros }: Pick<TrialUsage, 'elapsedMs' | 'costMicros'>
): TrialLimit | null {
  return elapsedMs !== null && elapsedMs >= trialTimeoutMs
    ? 'time_limit'
    : costMicros !== null && costMicros > limits.perTrial.costMicros
      ? 'cost_limit'
      : null
}

/** Whatever the scorer finds in the workspace, a trial that broke a limit didn't complete. */
export function limitedResult(result: TrialResult, brokenLimit: TrialLimit | null): TrialResult {
  return brokenLimit !== null && result.status === 'completed'
    ? { ...result, status: 'timeout', failureReason: brokenLimit }
    : result
}

/** One planned trial as the evaluator sees it. Any reason makes the result unusable. */
export type TrialEvidence = {
  trial: PlannedTrial
  result: TrialResult | null
  reasons: DecisionReason[]
  usage: TrialUsage
}

/** Why a delivered result can't count for either side. */
export function trialResultProblems(
  { plan, digest }: FrozenPlan,
  trial: PlannedTrial,
  result: TrialResult
): DecisionReason[] {
  const planned = plan.cases.find(({ caseId }) => caseId === trial.caseId)
  const { evidence, constraints, status, measurements } = result
  const problems: DecisionReason[] = []
  const report = (
    isProblem: boolean,
    code: string,
    subject = trial.operationId,
    evidenceIds: string[] = []
  ): void => {
    if (isProblem) {
      problems.push(decisionReason(code, subject, evidenceIds))
    }
  }
  report(result.operationId !== trial.operationId, 'operation_mismatch')
  report(result.planDigest !== digest, 'plan_mismatch')
  report(result.inputDigest !== planned?.inputDigest, 'input_mismatch')
  report(result.handoffDigest !== planned?.handoffDigest, 'handoff_mismatch')
  report(!result.isolatedSession, 'session_shared')
  for (const { definition } of plan.metrics) {
    const { id, range } = definition
    const value = Object.hasOwn(measurements, id) ? measurements[id].value : null
    // a cost, time or effort without a range still can't be negative
    const { min, max } = range ?? { min: 0, max: Infinity }
    report(value !== null && (value < min || value > max), 'value_outside_range', id)
  }
  const claimsSomething =
    status === 'completed' || constraints.some((constraint) => constraint.status !== 'unknown')
  report(
    claimsSomething && !evidence.some(({ quality }) => isCompleteQuality(quality)),
    'evidence_missing'
  )
  for (const { id, origin, partition, nature } of evidence) {
    report(origin === 'worker-claim', 'evidence_is_worker_claim', id, [id])
    report(partition !== plan.basis.partition, 'evidence_partition_mismatch', id, [id])
    report(nature !== plan.nature, 'evidence_nature_mismatch', id, [id])
  }
  return problems
}
