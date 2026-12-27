import { z } from 'zod'
import { DatasetProblem } from '../dataset/case-store'
import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  configurationDigest,
  decisionReason,
  epochMsSchema,
  sha256Schema,
  taskCohortSchema,
  tokenSchema,
  type DecisionReason
} from '../evidence/evidence-records'
import {
  loadRecording,
  recordedOrdinals,
  type AttemptRecording,
  type RecordedStore
} from '../experiments/attempt-recording'
import { testResults, testedAs } from '../experiments/hidden-test-scorer'
import { armConfiguration, conditionStatus, type RecordedCase } from '../experiments/recorded-plan'
import type { FindWork } from '../experiments/attempt-folders'
import type { LoopPolicyCandidate } from './loop-policy-candidate'
import { digestOfLoopPolicy } from './loop-recommendation'

const positive = z.number().int().positive()

/** The public setup record of one native arm: the loop policy a person chose. */
export const loopArmPolicySchema = z.strictObject({
  preset: z.string(),
  sessionPolicy: z.string().nullable(),
  handoff: z.string().nullable(),
  advice: z.string().nullable(),
  pacing: z.string(),
  asksBeforeNext: z.boolean(),
  agents: z
    .strictObject({
      exploration: z.string(),
      takesTurns: z.boolean(),
      critic: z.strictObject({ agent: z.string(), model: z.string().nullable() }).nullable()
    })
    .nullable(),
  race: z
    .strictObject({
      workers: z.number().int().nonnegative(),
      waves: z.number().int().nonnegative(),
      onStall: z.boolean()
    })
    .nullable(),
  checkpointRecovery: z.string().nullable(),
  limits: z.array(z.string())
})
export type LoopArmPolicy = ReturnType<typeof loopArmPolicySchema.parse>

/** The actionable setup text for one arm: the whole policy record, canonically written. */
export const loopArmSetup = (policy: LoopArmPolicy): string => canonicalJson(policy)

/** The steps an owner follows to run one arm's policy on a task, derived from the record. */
export function loopArmSteps(policy: LoopArmPolicy): string[] {
  const steps: string[] = [
    policy.handoff === null
      ? `session:${policy.sessionPolicy ?? 'unspecified'}`
      : `handoff:${policy.handoff}`,
    `preset:${policy.preset}`,
    `pacing:${policy.pacing}`
  ]
  if (policy.advice !== null) {
    steps.push(`advice:${policy.advice}`)
  }
  if (policy.asksBeforeNext) {
    steps.push('asks-before-next')
  }
  if (policy.agents !== null) {
    steps.push(
      policy.agents.critic === null ? 'critic:none' : `critic:${policy.agents.critic.agent}`
    )
  }
  if (policy.race !== null) {
    steps.push(`race:${policy.race.workers}x${policy.race.waves}`)
  }
  if (policy.checkpointRecovery !== null) {
    steps.push(`checkpoint-recovery:${policy.checkpointRecovery}`)
  }
  for (const limit of policy.limits) {
    steps.push(`limit:${limit}`)
  }
  return steps
}

/**
 * The subject a dataset experiment records for one loop arm. It is the configuration
 * digest of a definition-free recorded arm whose setup text is the arm's actual
 * policy record, so the subject, the setup shown to the owner and the pinned policy
 * digest all identify the same approved setup and drift apart loudly, never silently.
 */
export function loopArmSubject(which: string, policy: LoopArmPolicy): string {
  return configurationDigest(
    armConfiguration({
      id: which,
      name: which,
      setup: loopArmSetup(policy),
      definition: null,
      contextPolicy: null,
      strategy: null
    })
  )
}

export const loopPairedCaseSchema = z.strictObject({
  caseKey: tokenSchema,
  revision: positive,
  digest: sha256Schema,
  taskId: tokenSchema
})

/**
 * One frozen paired run. Cases, arms, limits and the dataset experiment are pinned at
 * start; editing any of them afterwards makes this record refuse, by name, instead of
 * quietly measuring something else. It activates nothing.
 */

const armSchema = (armId: 'baseline' | 'candidate') =>
  z.strictObject({
    armId: z.literal(armId),
    policyDigest: sha256Schema,
    subject: sha256Schema,
    setup: z.string().min(1).max(4000),
    steps: z.array(z.string().max(200)).max(64),
    policy: loopArmPolicySchema
  })

export const loopPairedRunSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('loop-paired-run'),
  isActive: z.literal(false),
  runId: tokenSchema,
  projectKey: z.string().min(1).max(512),
  candidateDigest: sha256Schema,
  cohort: taskCohortSchema,
  arms: z.strictObject({
    baseline: armSchema('baseline'),
    candidate: armSchema('candidate')
  }),
  datasetExperimentId: tokenSchema,
  freezeId: tokenSchema,
  cases: z.array(loopPairedCaseSchema).min(1).max(500),
  limits: z.strictObject({
    currency: z.literal('USD'),
    costMicros: positive,
    activeMs: positive,
    trialTimeoutMs: positive,
    maximumRepairs: z.number().int().nonnegative()
  }),
  minimumUnits: positive,
  approvalExpiresAt: epochMsSchema,
  createdAt: epochMsSchema
})
export type LoopPairedRun = ReturnType<typeof loopPairedRunSchema.parse>

export type LoopPairedAttempt = {
  operationId: string
  ordinal: number
  taskId: string
  arm: string
  subject: string
  repeat: number
  caseKey: string
}

/** Pins a started run to the candidate it was derived from. Registration happens before this. */
export function createLoopPairedRun(input: {
  runId: string
  candidate: LoopPolicyCandidate
  candidateDigest: string
  datasetExperimentId: string
  cases: LoopPairedRun['cases']
  baselinePolicy: LoopArmPolicy
  candidatePolicy: LoopArmPolicy
  now: number
}): LoopPairedRun {
  if (
    digestOfLoopPolicy(input.baselinePolicy) !== input.candidate.baselinePolicyDigest ||
    digestOfLoopPolicy(input.candidatePolicy) !== input.candidate.policyDigest
  ) {
    throw new Error('loop_arm_setup_unavailable')
  }
  const { candidate } = input
  return loopPairedRunSchema.parse({
    version: 1,
    kind: 'loop-paired-run',
    isActive: false,
    runId: input.runId,
    projectKey: candidate.projectKey,
    candidateDigest: input.candidateDigest,
    cohort: candidate.cohort,
    arms: {
      baseline: {
        armId: 'baseline',
        policyDigest: candidate.baselinePolicyDigest,
        subject: loopArmSubject('baseline', input.baselinePolicy),
        setup: loopArmSetup(input.baselinePolicy),
        steps: loopArmSteps(input.baselinePolicy),
        policy: input.baselinePolicy
      },
      candidate: {
        armId: 'candidate',
        policyDigest: candidate.policyDigest,
        subject: loopArmSubject('candidate', input.candidatePolicy),
        setup: loopArmSetup(input.candidatePolicy),
        steps: loopArmSteps(input.candidatePolicy),
        policy: input.candidatePolicy
      }
    },
    datasetExperimentId: input.datasetExperimentId,
    freezeId: candidate.dataset.freezeId,
    cases: input.cases,
    limits: candidate.limits,
    minimumUnits: candidate.minimumUnits,
    approvalExpiresAt: candidate.reviewer.expiresAt,
    createdAt: input.now
  })
}

export const loopPairedRunDigest = (run: LoopPairedRun): string =>
  canonicalDigest('loop-paired-run', run)

/** Every case under both arms, baseline first, in the pinned case order. Repetitions stay one. */
export function scheduleOf(run: LoopPairedRun): LoopPairedAttempt[] {
  const attempts: LoopPairedAttempt[] = []
  for (const pinnedCase of run.cases) {
    for (const which of ['baseline', 'candidate'] as const) {
      const ordinal = attempts.length
      attempts.push({
        operationId: `${run.runId}:${ordinal}`,
        ordinal,
        taskId: pinnedCase.taskId,
        arm: which,
        subject: which === 'baseline' ? run.arms.baseline.subject : run.arms.candidate.subject,
        repeat: 1,
        caseKey: pinnedCase.caseKey
      })
    }
  }
  return attempts
}

/** The folder work for one run, in the shape the attempt-folder machinery consumes. */
export function loopFindWork(run: LoopPairedRun, isClosed: boolean): FindWork {
  return (store, workId) => {
    if (workId !== run.runId) {
      throw new DatasetProblem('loop_run_unknown', workId)
    }
    if (isClosed) {
      throw new DatasetProblem('loop_run_closed', run.runId)
    }
    return { datasetExperimentId: run.datasetExperimentId, attempts: scheduleOf(run) }
  }
}

/** Recorded attempts whose hidden tests have not run yet. */
export function untestedLoopAttempts(
  store: RecordedStore,
  run: LoopPairedRun
): LoopPairedAttempt[] {
  if (store.datasets.experiments.get(run.datasetExperimentId).unreplayableReason !== null) {
    return []
  }
  const results = testResults(store, run.datasetExperimentId)
  const recorded = recordedOrdinals(store, run.runId)
  return scheduleOf(run).filter(
    (attempt) =>
      recorded.has(attempt.ordinal) &&
      !results.has(testedAs(attempt.taskId, attempt.subject, attempt.repeat))
  )
}

/** Runs the independent hidden tests for every recorded attempt that has no result yet. */
/**
 * Runs the independent hidden tests for recorded attempts that have none yet,
 * stopping between attempts when `shouldStop` says consent was revoked or the
 * run closed meanwhile. Attempts already scored stay scored; the rest remain
 * untested and derive omits them by name.
 */
export async function scoreLoopPairedRun(
  store: RecordedStore,
  run: LoopPairedRun,
  shouldStop?: () => Promise<boolean>
): Promise<{ scored: number; stopped: boolean }> {
  let scored = 0
  for (const attempt of untestedLoopAttempts(store, run)) {
    if (shouldStop !== undefined && (await shouldStop())) {
      return { scored, stopped: true }
    }
    const recording = loadRecording(store, run.runId, attempt.ordinal)
    if (recording) {
      await store.datasets.experiments.score(
        run.datasetExperimentId,
        attempt.taskId,
        attempt.subject,
        recording.change,
        attempt.repeat
      )
      scored += 1
    }
  }
  return { scored, stopped: false }
}

const armEvidenceSchema = z.strictObject({
  status: z.enum(['passed', 'failed', 'timeout', 'unavailable']),
  hiddenTestsPassed: z.boolean().nullable(),
  constraints: z.array(z.strictObject({ status: z.enum(['passed', 'failed', 'unknown']) })),
  costMicros: z.number().int().nonnegative().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  overLimit: z.boolean()
})

/**
 * The nonacting comparison derived from the recorded pairs: per-case redacted arm
 * evidence plus counts. It carries no case answers, titles or check names, adopts
 * nothing and enables nothing live.
 */
export const loopPairedComparisonSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('loop-paired-comparison'),
  isActive: z.literal(false),
  adoption: z.literal('none'),
  runId: tokenSchema,
  candidateDigest: sha256Schema,
  projectKey: z.string().min(1).max(512),
  derivedAt: epochMsSchema,
  pairs: z.array(
    z.strictObject({
      caseKey: tokenSchema,
      baseline: armEvidenceSchema.nullable(),
      candidate: armEvidenceSchema.nullable(),
      omittedReason: tokenSchema.nullable()
    })
  ),
  summary: z.strictObject({
    plannedPairs: z.number().int().nonnegative(),
    completePairs: z.number().int().nonnegative(),
    omittedPairs: z.number().int().nonnegative(),
    baselinePassed: z.number().int().nonnegative(),
    candidatePassed: z.number().int().nonnegative(),
    baselineTimeouts: z.number().int().nonnegative(),
    candidateTimeouts: z.number().int().nonnegative(),
    overLimitAttempts: z.number().int().nonnegative()
  })
})
export type LoopPairedComparison = ReturnType<typeof loopPairedComparisonSchema.parse>

export type LoopTestResult = {
  taskId: string
  subject: string
  attempt: number
  outcome: string
  failedChecks: readonly string[]
}

export type LoopDeriveInput = {
  run: LoopPairedRun
  recordings: readonly (AttemptRecording | null)[]
  results: readonly LoopTestResult[]
  evaluatorCases: readonly RecordedCase[]
  caseDigests: readonly { caseKey: string; digest: string | null }[]
  isUnreplayable: boolean
  now: number
}

const evidenceOf = (
  run: LoopPairedRun,
  recording: AttemptRecording,
  result: LoopTestResult | undefined,
  about: RecordedCase
): ReturnType<typeof armEvidenceSchema.parse> => {
  const judged =
    result !== undefined && (result.outcome === 'passed' || result.outcome === 'failed')
  const status =
    recording.ended === 'timed-out'
      ? 'timeout'
      : result === undefined || result.outcome === 'unavailable'
        ? 'unavailable'
        : result.outcome === 'passed'
          ? 'passed'
          : 'failed'
  const spent = recording.spend === null ? null : recording.spend.micros
  return armEvidenceSchema.parse({
    status,
    hiddenTestsPassed: judged ? result.outcome === 'passed' : null,
    // Per-case checks stay evaluator-private: only statuses leave this module,
    // in that case's own recorded check order, never the check names.
    constraints: (about.checks ?? []).map((check) => ({
      status: judged ? conditionStatus(`check:${check}`, about, result.failedChecks) : 'unknown'
    })),
    costMicros: spent,
    durationMs: recording.durationMs,
    overLimit:
      recording.ended === 'timed-out' ||
      (spent !== null && spent > run.limits.costMicros) ||
      (recording.durationMs !== null && recording.durationMs > run.limits.trialTimeoutMs)
  })
}

/**
 * Derives the comparison from recorded pairs only. A pair with a missing attempt, an
 * unscored attempt, an erased case or a snapshot that no longer matches its pinned
 * case digest is omitted and counted, never silently dropped or scored as a pass.
 */
export function deriveLoopComparison(input: LoopDeriveInput): LoopPairedComparison {
  const { run, recordings, results, evaluatorCases, caseDigests, isUnreplayable, now } = input
  const schedule = scheduleOf(run)
  const pairs: LoopPairedComparison['pairs'] = []
  const summary = {
    plannedPairs: run.cases.length,
    completePairs: 0,
    omittedPairs: 0,
    baselinePassed: 0,
    candidatePassed: 0,
    baselineTimeouts: 0,
    candidateTimeouts: 0,
    overLimitAttempts: 0
  }
  for (const pinnedCase of run.cases) {
    const about = evaluatorCases.find((item) => item.taskId === pinnedCase.taskId)
    const currentDigest =
      caseDigests.find((item) => item.caseKey === pinnedCase.caseKey)?.digest ?? null
    const armAttempts = schedule.filter((attempt) => attempt.caseKey === pinnedCase.caseKey)
    const loadArm = (attempt: LoopPairedAttempt) => {
      const recording = recordings[attempt.ordinal] ?? null
      if (recording === null) {
        return { omitted: 'attempt_missing' as const, evidence: null }
      }
      if (isUnreplayable || about === undefined) {
        return { omitted: 'case_erased' as const, evidence: null }
      }
      if (currentDigest !== pinnedCase.digest || recording.input !== about.inputDigest) {
        return { omitted: 'snapshot_changed' as const, evidence: null }
      }
      const result = results.find(
        (item) =>
          item.taskId === attempt.taskId &&
          item.subject === attempt.subject &&
          item.attempt === attempt.repeat
      )
      if (result === undefined) {
        return { omitted: 'not_scored' as const, evidence: null }
      }
      return { omitted: null, evidence: evidenceOf(run, recording, result, about) }
    }
    const baselineAttempt = armAttempts.find((attempt) => attempt.arm === 'baseline')
    const candidateAttempt = armAttempts.find((attempt) => attempt.arm === 'candidate')
    const baseline = baselineAttempt
      ? loadArm(baselineAttempt)
      : { omitted: 'attempt_missing' as const, evidence: null }
    const candidate = candidateAttempt
      ? loadArm(candidateAttempt)
      : { omitted: 'attempt_missing' as const, evidence: null }
    const omittedReason = baseline.omitted ?? candidate.omitted ?? null
    const baselineEvidence = omittedReason === null ? baseline.evidence : null
    const candidateEvidence = omittedReason === null ? candidate.evidence : null
    if (omittedReason !== null || baselineEvidence === null || candidateEvidence === null) {
      summary.omittedPairs += 1
    } else {
      summary.completePairs += 1
      if (baselineEvidence.status === 'passed') {
        summary.baselinePassed += 1
      }
      if (candidateEvidence.status === 'passed') {
        summary.candidatePassed += 1
      }
      if (baselineEvidence.status === 'timeout') {
        summary.baselineTimeouts += 1
      }
      if (candidateEvidence.status === 'timeout') {
        summary.candidateTimeouts += 1
      }
      summary.overLimitAttempts +=
        (baselineEvidence.overLimit ? 1 : 0) + (candidateEvidence.overLimit ? 1 : 0)
    }
    pairs.push({
      caseKey: pinnedCase.caseKey,
      baseline: baselineEvidence,
      candidate: candidateEvidence,
      omittedReason
    })
  }
  return loopPairedComparisonSchema.parse({
    version: 1,
    kind: 'loop-paired-comparison',
    isActive: false,
    adoption: 'none',
    runId: run.runId,
    candidateDigest: run.candidateDigest,
    projectKey: run.projectKey,
    derivedAt: now,
    pairs,
    summary
  })
}

/** One open attempt folder of a run, as the loops read reports it for exact resume. */
export type LoopOpenFolder = {
  workspaceId: string
  arm: string
  caseKey: string | null
  path: string | null
}

/**
 * Why a stored run's arm bindings no longer describe their pinned policies: the
 * policy record, setup text, steps or subject were edited after the run started.
 */
export function loopArmBindingDrift(run: LoopPairedRun): string[] {
  for (const arm of [run.arms.baseline, run.arms.candidate]) {
    if (
      digestOfLoopPolicy(arm.policy) !== arm.policyDigest ||
      loopArmSetup(arm.policy) !== arm.setup ||
      loopArmSubject(arm.armId, arm.policy) !== arm.subject ||
      loopArmSteps(arm.policy).join('|') !== arm.steps.join('|')
    ) {
      return ['loop_arm_setup_unavailable']
    }
  }
  return []
}

export const loopPairedReasons = (codes: readonly string[]): DecisionReason[] =>
  codes.map((code) => decisionReason(code, null))
