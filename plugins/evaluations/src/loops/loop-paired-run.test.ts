import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openDatasetFixture, smallCase } from '../contracts/dataset-fixture'
import type { Actor } from '../evidence/evidence-records'
import {
  loadRecording,
  recordedStore,
  type AttemptRecording,
  type RecordedStore
} from '../experiments/attempt-recording'
import { openAttemptFolders, openFolders, takeResult } from '../experiments/attempt-folders'
import { policyOf } from './loop-cohorts'
import { evaluatorCases } from '../experiments/experiment-approval'
import type { JudgedLoop, LoopOutcome } from './loop-outcomes'
import { judgedLoop } from './loop-scenario.fixture'
import type { LoopSummary } from './loop-record'
import {
  buildLoopPolicyCandidate,
  loopPolicyCandidateDigest,
  type LoopCandidateBuildInput,
  type LoopPolicyCandidate
} from './loop-policy-candidate'
import { recommendLoopPolicy, type LoopConditions } from './loop-recommendation'
import { describeLoops } from './loop-report'
import {
  createLoopPairedRun,
  deriveLoopComparison,
  loopArmBindingDrift,
  loopArmPolicySchema,
  loopArmSteps,
  loopArmSubject,
  loopFindWork,
  loopPairedComparisonSchema,
  loopPairedRunSchema,
  scheduleOf,
  scoreLoopPairedRun
} from './loop-paired-run'

const FAILED: LoopOutcome = { state: 'failed', from: 'issue', reason: 'reverted' }
const OWNER: Actor = { kind: 'user', id: 'owner' }
const NOW = Date.parse('2026-09-01T00:00:00.000Z')
const DAY = 86_400_000
const CONDITIONS: LoopConditions = {
  objective: 'complete',
  agent: 'claude',
  model: 'model-a',
  judge: null,
  taskClass: 'bug-fix',
  risk: 'low'
}
const FAMILY_DIGEST = 'a'.repeat(64)
const RULE_DIGEST = 'b'.repeat(64)

type Change = (before: LoopSummary) => LoopSummary
const withPolicy =
  (changes: Partial<LoopSummary['policy']>): Change =>
  (before) => ({ ...before, policy: { ...before.policy, ...changes } })
const continues = withPolicy({ sessionPolicy: 'continue' })

const many = (
  count: number,
  name: string,
  changes: Partial<Omit<JudgedLoop, 'summary'>> = {},
  summary?: Change
): JudgedLoop[] =>
  Array.from({ length: count }, (_, index) =>
    judgedLoop(`${name}-${index}`, { issueId: `SHOP-${name}-${index}`, ...changes }, summary)
  )

const qualifiedLoops = (): JudgedLoop[] => [
  ...many(20, 'fresh'),
  ...many(20, 'same', { outcome: FAILED }, continues)
]

const familyMapFor = (loops: readonly JudgedLoop[]) =>
  new Map(
    loops.flatMap((loop) => {
      const identity = loop.link?.issueKey ?? loop.issueId
      return identity === null ? [] : [[identity, `family-${identity}`]]
    })
  )

const candidateOf = (loops: readonly JudgedLoop[], freeze: LoopCandidateBuildInput['freeze']) => {
  const recommendationResult = recommendLoopPolicy({
    projectKey: 'project:shop',
    loops,
    conditions: CONDITIONS,
    requestedBy: OWNER,
    isHistoryComplete: true,
    familyOf: familyMapFor(loops),
    familyDigest: FAMILY_DIGEST,
    ruleDigest: RULE_DIGEST,
    withdrawnScopes: [],
    selectedPolicyDigest: null,
    now: NOW
  })
  if (!recommendationResult.ok) {
    throw new Error('expected a hypothesis')
  }
  const recommendation = recommendationResult.recommendation
  const [baseline] = recommendation.alternatives
  if (!baseline) {
    throw new Error('expected a baseline alternative')
  }
  const built = buildLoopPolicyCandidate({
    projectKey: 'project:shop',
    recommendation,
    baselinePolicyDigest: baseline.policyDigest,
    freeze,
    partition: 'validation',
    scoring: { id: 'outcome-rule', revision: 1, digest: RULE_DIGEST },
    limits: {
      currency: 'USD',
      costMicros: 5_000_000,
      activeMs: 3_600_000,
      trialTimeoutMs: 1_800_000,
      maximumRepairs: 0
    },
    minimumUnits: 1,
    author: OWNER,
    reviewer: { actor: OWNER, decisionId: 'owner-review-1', decidedAt: NOW, expiresAt: NOW + DAY },
    now: NOW,
    loops,
    isHistoryComplete: true,
    familyOf: familyMapFor(loops),
    familyDigest: FAMILY_DIGEST,
    ruleDigest: RULE_DIGEST,
    withdrawnScopes: [],
    selectedPolicyDigest: null
  })
  if (!built.ok) {
    throw new Error(`expected a candidate, got ${JSON.stringify(built.reasons)}`)
  }
  return built.candidate
}

const caseWithCohort = (label: 'defect' | 'clean-control') => {
  const value = smallCase('fixone', label, 7)
  return {
    ...value,
    facts: { ...value.facts, taskClass: 'bug-fix' as const, risk: 'low' as const }
  }
}

it('runs baseline and candidate attempts on frozen cases and derives a redacted comparison', async () => {
  const fixture = await openDatasetFixture()
  const defectKey = fixture.admit(caseWithCohort('defect'))
  const controlKey = fixture.admit(caseWithCohort('clean-control'))
  expect(defectKey).not.toBe(controlKey)
  const freeze = fixture.partitions.freeze({ fixone: 'validation' }, 'owner')
  const loops = qualifiedLoops()
  const candidate: LoopPolicyCandidate = candidateOf(loops, freeze)
  expect(candidate.cases).toHaveLength(2)
  expect(candidate.dataset.partition).toBe('validation')

  const candidatePolicy = loopArmPolicySchema.parse(candidate.policy)
  const baselineLoop = loops.find(
    (loop) => loop.summary !== null && loop.issueId?.startsWith('SHOP-same')
  )
  if (!baselineLoop?.summary) {
    throw new Error('expected a baseline loop')
  }
  const baselinePolicy = loopArmPolicySchema.parse(policyOf(baselineLoop.summary))
  expect(loopArmSteps(candidatePolicy)[0]).toBe(
    candidatePolicy.handoff === null
      ? `session:${candidatePolicy.sessionPolicy}`
      : `handoff:${candidatePolicy.handoff}`
  )
  expect(loopArmSubject('candidate', candidatePolicy)).not.toBe(
    loopArmSubject('baseline', baselinePolicy)
  )
  const registered = fixture.experiments.register(
    freeze.freezeId,
    'shortlist',
    [loopArmSubject('candidate', candidatePolicy)],
    loopArmSubject('baseline', baselinePolicy)
  )
  const tasks = fixture.experiments.evaluatorTasks(registered.experimentId)
  const cases = candidate.cases.map((pinned) => {
    const task = tasks.find((item) => item.caseKey === pinned.caseKey)
    if (!task) {
      throw new Error('registered task missing')
    }
    return { ...pinned, taskId: task.taskId }
  })
  const run = createLoopPairedRun({
    runId: 'looprun-test-1',
    candidate,
    candidateDigest: loopPolicyCandidateDigest(candidate),
    datasetExperimentId: registered.experimentId,
    cases,
    baselinePolicy,
    candidatePolicy,
    now: NOW
  })
  expect(run.arms.candidate.setup).toContain(candidatePolicy.sessionPolicy)
  expect(run.arms.baseline.steps.length).toBeGreaterThan(0)
  expect(loopArmBindingDrift(run)).toEqual([])
  expect(
    loopArmBindingDrift({
      ...run,
      arms: { ...run.arms, baseline: { ...run.arms.baseline, steps: ['bogus'] } }
    })
  ).toEqual(['loop_arm_setup_unavailable'])
  expect(loopPairedRunSchema.parse(run)).toEqual(run)
  expect(run.isActive).toBe(false)
  expect(scheduleOf(run)).toHaveLength(4)

  const store: RecordedStore = recordedStore({
    cases: fixture.cases,
    partitions: fixture.partitions,
    workspaces: fixture.workspaces,
    experiments: fixture.experiments,
    vault: fixture.vault
  })
  let isOver = true
  const findWork = loopFindWork(run, () => isOver)
  await expect(openAttemptFolders(store, run.runId, Date.now(), findWork)).rejects.toThrow(
    'loop_run_closed'
  )
  expect(openFolders(store, run.runId)).toEqual([])
  isOver = false
  await openAttemptFolders(store, run.runId, Date.now() + 10_000, findWork)
  const folders = openFolders(store, run.runId)
  expect(folders).toHaveLength(4)
  const schedule = scheduleOf(run)
  for (const folder of folders) {
    const attempt = schedule.find((item) => item.operationId === folder.operationId)
    if (!attempt || !folder.path) {
      throw new Error('folder without schedule or path')
    }
    const pinned = cases.find((item) => item.caseKey === attempt.caseKey)
    const stored = pinned ? fixture.cases.get(pinned.caseKey, pinned.revision) : null
    const isControl = stored?.facts.label === 'clean-control'
    const answer = 7
    const value = attempt.arm === 'candidate' || isControl ? answer : answer + 1
    writeFileSync(join(folder.path, 'answer.js'), `export const fixone = () => ${value}\n`)
    await takeResult(
      store,
      folder.workspaceId,
      {
        ended: 'answered',
        durationMs: 1200,
        spend: { currency: 'USD', micros: attempt.arm === 'candidate' ? 9_000_000 : 100 },
        isNewSession: attempt.arm === 'candidate',
        environment: null,
        providers: null,
        repair: null
      },
      OWNER,
      findWork
    )
  }

  // Scoring stops between attempts when consent disappears mid-loop; the
  // already-scored attempt stays scored and a later pass finishes the rest.
  let stopChecks = 0
  const partial = await scoreLoopPairedRun(store, run, async () => {
    stopChecks += 1
    return stopChecks > 1
  })
  expect(partial).toEqual({ scored: 1, stopped: true })
  expect(await scoreLoopPairedRun(store, run)).toMatchObject({ scored: 3, stopped: false })
  const recordings = schedule.map((attempt) => loadRecording(store, run.runId, attempt.ordinal))
  const derive = (overrides: {
    caseDigests?: { caseKey: string; digest: string | null }[]
    recordings?: readonly (AttemptRecording | null)[]
  }) =>
    deriveLoopComparison({
      run,
      recordings: overrides.recordings ?? recordings,
      results: fixture.experiments.evaluatorResults(registered.experimentId),
      evaluatorCases: evaluatorCases(store, registered.experimentId),
      caseDigests:
        overrides.caseDigests ??
        cases.map((pinned) => ({ caseKey: pinned.caseKey, digest: pinned.digest })),
      isUnreplayable: false,
      now: NOW
    })

  const comparison = derive({})
  expect(loopPairedComparisonSchema.parse(comparison)).toEqual(comparison)
  expect(comparison.isActive).toBe(false)
  expect(comparison.summary).toMatchObject({
    plannedPairs: 2,
    completePairs: 2,
    omittedPairs: 0,
    candidatePassed: 2,
    baselinePassed: 1,
    overLimitAttempts: 2
  })
  const defectPair = comparison.pairs.find((pair) => pair.caseKey === defectKey)
  expect(defectPair?.baseline?.status).toBe('failed')
  expect(defectPair?.candidate?.status).toBe('passed')
  expect(defectPair?.candidate?.overLimit).toBe(true)
  // Distinct inputs, distinct verdicts: baseline spend is within the shared
  // 5_000_000 cap, candidate spend is truly over it on both cases (2 attempts).
  expect(defectPair?.baseline).toMatchObject({ costMicros: 100, overLimit: false })
  expect(defectPair?.candidate).toMatchObject({ costMicros: 9_000_000, overLimit: true })
  expect(defectPair?.baseline?.constraints).toEqual([{ status: 'failed' }])
  // Redacted: no expected answers, titles or check details travel with the comparison.
  const serialized = JSON.stringify(comparison)
  expect(serialized).not.toContain('Returns 7')
  expect(serialized).not.toContain('fixone 7')
  expect(serialized).not.toContain('wrong-answer')

  // As in an experiment, an attempt that took exactly the time limit broke it.
  const atTheLimit = derive({
    recordings: recordings.map((item) => item && { ...item, durationMs: run.limits.trialTimeoutMs })
  })
  expect(atTheLimit.summary.overLimitAttempts).toBe(4)

  // An edited snapshot (pinned digest no longer matches) omits its pair by name.
  const tampered = derive({
    caseDigests: cases.map((pinned) => ({
      caseKey: pinned.caseKey,
      digest: pinned.caseKey === defectKey ? '9'.repeat(64) : pinned.digest
    }))
  })
  expect(tampered.summary).toMatchObject({ completePairs: 1, omittedPairs: 1 })
  expect(tampered.pairs.find((pair) => pair.caseKey === defectKey)?.omittedReason).toBe(
    'snapshot_changed'
  )

  // A missing attempt omits its pair instead of counting as a pass or a failure.
  const missing = derive({
    recordings: recordings.map((item, index) => (index === 0 ? null : item))
  })
  expect(missing.summary.omittedPairs).toBe(1)
  expect(missing.pairs[0]?.omittedReason).toBe('attempt_missing')

  // Runs that are over make way in the list. One that isn't can only be resumed there.
  const newer = Array.from({ length: 8 }, (_, index) => ({
    ...run,
    runId: `looprun-over-${index}`,
    createdAt: run.createdAt + 1 + index
  }))
  const listed = describeLoops(
    [],
    {
      sync: null,
      isObserving: true,
      hasRule: true,
      pairedRuns: [run, ...newer],
      comparisons: newer.map(({ runId }) => ({ ...comparison, runId })),
      now: NOW
    },
    0
  ).pairedRuns
  expect(listed.filter(({ isOver }) => !isOver).map(({ runId }) => runId)).toEqual([run.runId])
  expect(listed.length).toBeLessThan(newer.length)
})

it('rolls back a registration when the surrounding transaction fails', async () => {
  const fixture = await openDatasetFixture()
  fixture.admit(caseWithCohort('defect'))
  fixture.admit(caseWithCohort('clean-control'))
  const freeze = fixture.partitions.freeze({ fixone: 'validation' }, 'owner')
  expect(() =>
    fixture.db.transaction(() => {
      fixture.experiments.register(freeze.freezeId, 'shortlist', ['subject-a'], 'subject-b')
      throw new Error('boom')
    })
  ).toThrow('boom')
  expect(fixture.experiments.list()).toEqual([])
})
