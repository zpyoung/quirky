import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { openDatasetFixture } from '../contracts/dataset-fixture'
import type { DatasetContext, WithProjectDb } from '../dataset/dataset-commands'
import { uploads } from '../dataset/dataset-commands'
import { configurationDigest, type Actor } from '../evidence/evidence-records'
import { evaluationVerdictDigest, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import {
  bindingDigestOf,
  measuredBindingOf,
  saveMeasuredBinding,
  saveMeasuredTrial
} from '../experiments/measured-approval'
import { TRIAL_CONTRACTS, type TrialAccessSupport } from '../experiments/measured-guarantees'
import { fixturePlan } from '../experiments/experiment-fixtures'
import { openExperiment, saveVerdicts } from '../experiments/experiment-runner'
import { openRecords } from '../records/sealed-records'
import { readableRecords } from '../records/readable-records.fixture'
import type { EvaluationRecords } from '../records/evaluation-records'
import { EvaluationsDb } from '../store/evaluations-db'
import {
  cancelDryRunAdmission,
  decideAdmission,
  hostOptOutMarkerPath,
  readHostOptOut,
  recordDryRunAdmission,
  snapshotOf,
  writeHostOptOut,
  type AdmissionRequest,
  type AdmissionSnapshot
} from './deployment-admission'
import type { CurrentProviderObservation } from './deployment-observation'
import { changeDeployments } from './deployment-commands'
import {
  freezeDeploymentPlan,
  type DeploymentPlan,
  type DeploymentPlanFile
} from './deployment-plan'
import type { DeploymentState } from './deployment-state'
import {
  approveLiveTrial,
  assignUnit,
  deploymentKey,
  loadDeployment,
  openDeployment,
  qualifyDeployment,
  recordOutcome,
  stopDeployment
} from './deployment-store'

const sha = (character: string): string => character.repeat(64)
const revision = (id: string, character: string) => ({ id, revision: 1, digest: sha(character) })
const author: Actor = { kind: 'user', id: 'author-1' }
const reviewer: Actor = { kind: 'user', id: 'owner-1' }
const providers = sha('5')

// Synthetic fixtures: a fake-probe binding chain for admission tests, never measured
// evidence. Recorded tests save the matching binding via `openTrial` (`saveBinding`).
const SYNTHETIC_SUPPORT: TrialAccessSupport = {
  isolated: true,
  workspaceWrites: 'confined',
  filesOutsideWorkspace: 'denied',
  hardCostCap: true
}
const bindingFixture = () =>
  measuredBindingOf({
    planDigest: sha('9'),
    datasetExperimentId: 'dataset-1',
    agent: 'omp',
    model: 'synthetic-model',
    effort: null,
    costMicros: 1_000,
    activeMs: 60_000,
    probe: {
      contracts: Object.fromEntries(TRIAL_CONTRACTS.map((name) => [name, 1])),
      support: SYNTHETIC_SUPPORT
    },
    by: reviewer,
    at: 100,
    expiresAt: 100_000
  })
const syntheticObservation = (
  verdict: EvaluationVerdict = verdictOf()
): CurrentProviderObservation => ({
  projectKey,
  experimentId: verdict.experimentId,
  verdictId: verdict.id,
  verdictDigest: evaluationVerdictDigest(verdict),
  planDigest: verdict.planDigest,
  providersDigest: verdict.basis.providers ?? providers,
  bindingDigest: bindingDigestOf(bindingFixture()),
  agent: 'omp',
  model: 'synthetic-model',
  sessionId: 'session-fixture-1',
  observedAt: 0
})
const saveBinding = (store: EvaluationRecords, binding = bindingFixture()): void => {
  store.transaction(() => {
    saveMeasuredBinding({ records: store, projectKey }, 'experiment-1', binding)
    saveMeasuredTrial(
      { records: store, projectKey },
      {
        version: 1,
        experimentId: 'experiment-1',
        sendOperationId: 'send-1',
        trialOperationId: 'trial-1',
        ordinal: 0,
        caseId: 'case-1',
        armId: 'candidate-1',
        repeat: 1,
        workspaceId: 'workspace-1',
        bindingDigest: bindingDigestOf(binding),
        hostWorkspaceId: 'host-ws-1',
        sessionId: 'session-fixture-1',
        model: 'synthetic-model',
        phase: 'sealed',
        problem: null,
        spendMicros: 1,
        durationMs: 1,
        inputDigest: sha('1'),
        at: 100
      },
      true
    )
  })
}
const NOW = 2_000
const projectKey = 'project:shop'

const priorRef = {
  id: 'prior-1',
  configuration: { definition: revision('prior-def', 'a'), contextPolicy: null },
  parentDigest: sha('0'),
  capabilities: ['tools:read']
}
const priorDigest = configurationDigest(priorRef.configuration)
const candidateRef = {
  id: 'candidate-1',
  configuration: { definition: revision('candidate-def', 'b'), contextPolicy: null },
  parentDigest: priorDigest,
  capabilities: ['tools:read']
}
const candidateDigest = configurationDigest(candidateRef.configuration)
const scoring = revision('scoring', 'e')

const planFileOf = (deploymentId = 'admission-1'): DeploymentPlanFile => ({
  format: 'quirky.deployment-plan',
  version: 1,
  deploymentId,
  name: 'Candidate rollout',
  author,
  candidate: candidateRef,
  prior: priorRef,
  scoring,
  shortlistDigest: null,
  reviewer: { actor: reviewer, decisionId: 'review-1', decidedAt: 100, expiresAt: 100_000 },
  budget: { currency: 'USD', costMicros: 1_000, activeMs: 60_000 },
  minimumUnits: 5,
  observationWindowMs: 86_400_000,
  liveTrialPercent: 100,
  criticalConstraints: ['permissions']
})

function planOf(deploymentId = 'admission-1'): DeploymentPlan {
  const frozen = freezeDeploymentPlan(planFileOf(deploymentId))
  if (!frozen.ok) {
    throw new Error(JSON.stringify(frozen.reasons))
  }
  return frozen.frozen.plan
}

function verdictOf(change: Partial<EvaluationVerdict> = {}): EvaluationVerdict {
  return {
    version: 1,
    id: 'verdict-admission',
    experimentId: 'experiment-1',
    planDigest: sha('9'),
    shortlistDigest: null,
    basis: {
      cohort: { projectKey: 'folder:/work', taskClass: 'bug-fix', risk: 'high' },
      dataset: revision('dataset', '2'),
      partition: 'validation',
      scoring,
      environment: sha('4'),
      providers,
      resourceLimits: null
    },
    nature: 'measured',
    origin: 'launched',
    outcome: 'eligible',
    candidate: {
      configurationDigest: candidateDigest,
      constraints: [{ id: 'permissions', status: 'passed', reason: null }],
      measurements: {}
    },
    baseline: { configurationDigest: priorDigest, constraints: [], measurements: {} },
    effects: {},
    coverage: { units: 10, plannedPairs: 10, completePairs: 10, omittedPairs: 0 },
    reasons: [],
    evidenceIds: ['evidence-1'],
    evaluator: { kind: 'plugin', id: 'evaluator' },
    startedAt: 50,
    decidedAt: 60,
    ...change
  }
}

const snapshotOfTest = (change: Partial<AdmissionSnapshot> = {}): AdmissionSnapshot => ({
  deploymentId: 'admission-1',
  plan: planOf(),
  phase: 'trial',
  qualifiedVerdictId: 'verdict-admission',
  qualifiedVerdictDigest: evaluationVerdictDigest(verdictOf()),
  liveApprovedAt: 900,
  spentKnownMicros: 250,
  providersDigest: providers,
  hasPendingAssignment: false,
  ...change
})

function requestOf(change: Partial<AdmissionRequest> = {}): AdmissionRequest {
  return {
    unitId: 'unit-1',
    now: NOW,
    observation: syntheticObservation(),
    hasActiveCorrection: false,
    hostOptedOut: false,
    verdict: verdictOf(),
    snapshot: snapshotOfTest(),
    ...change
  }
}

const codesOf = (request: AdmissionRequest): string[] =>
  decideAdmission(request).reasons.map(({ code }) => code)

describe('dry-run decision', () => {
  it('admits a qualified live unit and reports the untouched remaining budget', () => {
    expect(decideAdmission(requestOf())).toEqual({
      ok: true,
      isNew: true,
      reasons: [],
      remainingCostMicros: 750
    })
  })

  it('refuses while a correction is active or unknown, and on unknown clock or providers', () => {
    expect(codesOf(requestOf({ hasActiveCorrection: true }))).toEqual([
      'deployment_active_correction'
    ])
    expect(codesOf(requestOf({ hasActiveCorrection: null }))).toEqual([
      'deployment_active_correction'
    ])
    expect(codesOf(requestOf({ hostOptedOut: true }))).toEqual(['deployment_disabled'])
    expect(codesOf(requestOf({ hostOptedOut: null }))).toEqual(['deployment_disabled'])
    expect(codesOf(requestOf({ now: null }))).toEqual(['deployment_active_time_unknown'])
    expect(codesOf(requestOf({ observation: null }))).toEqual(['deployment_providers_unknown'])
    // The exact approved pin is checked in addition to binding identity, never instead.
    expect(
      codesOf(requestOf({ observation: { ...syntheticObservation(), providersDigest: sha('9') } }))
    ).toEqual(['deployment_provider_drift'])
    const otherPin = verdictOf({ basis: { ...verdictOf().basis, providers: sha('9') } })
    expect(
      codesOf(
        requestOf({
          verdict: otherPin,
          observation: syntheticObservation(otherPin),
          snapshot: snapshotOfTest({
            qualifiedVerdictDigest: evaluationVerdictDigest(otherPin)
          })
        })
      )
    ).toContain('deployment_provider_drift')
    // Invalid times never pass: a nonfinite decision clock or observation stamp is unknown.
    expect(codesOf(requestOf({ now: Number.NaN }))).toEqual(['deployment_active_time_unknown'])
    expect(
      codesOf(
        requestOf({
          observation: { ...syntheticObservation(), observedAt: Number.POSITIVE_INFINITY }
        })
      )
    ).toEqual(['deployment_providers_unknown'])
    expect(
      codesOf(requestOf({ observation: { ...syntheticObservation(), verdictDigest: sha('9') } }))
    ).toEqual(['deployment_provider_drift'])
  })

  it('refuses rejected, stale, unapproved, unqualified and expired evidence', () => {
    const rejected = verdictOf({ outcome: 'rejected' })
    expect(
      codesOf(
        requestOf({
          verdict: rejected,
          snapshot: snapshotOfTest({
            qualifiedVerdictDigest: evaluationVerdictDigest(rejected)
          })
        })
      )
    ).toContain('verdict_not_eligible')
    const stale = verdictOf()
    stale.basis = { ...stale.basis, scoring: revision('scoring', 'f') }
    expect(
      codesOf(
        requestOf({
          verdict: stale,
          snapshot: snapshotOfTest({ qualifiedVerdictDigest: evaluationVerdictDigest(stale) })
        })
      )
    ).toContain('deployment_scoring_changed')
    // A verdict that is not the currently qualified one never passes on a cached pin.
    expect(codesOf(requestOf({ verdict: verdictOf({ id: 'verdict-other' }) }))).toEqual([
      'deployment_already_qualified'
    ])
    expect(codesOf(requestOf({ now: 100_001 }))).toContain('deployment_approval_expired')
    expect(
      codesOf(
        requestOf({
          snapshot: snapshotOfTest({ qualifiedVerdictId: null, qualifiedVerdictDigest: null })
        })
      )
    ).toEqual(['deployment_not_qualified'])
    expect(
      codesOf(requestOf({ snapshot: snapshotOfTest({ phase: 'shadow', liveApprovedAt: null }) }))
    ).toEqual(['deployment_not_approved'])
    expect(codesOf(requestOf({ verdict: null }))).toEqual(['deployment_unknown'])
    expect(codesOf(requestOf({ snapshot: null }))).toEqual(['deployment_unknown'])
  })

  it('refuses rolled-back snapshots, pending work and exhausted budgets', () => {
    expect(codesOf(requestOf({ snapshot: snapshotOfTest({ phase: 'rolled-back' }) }))).toEqual([
      'deployment_stopped'
    ])
    expect(
      codesOf(requestOf({ snapshot: snapshotOfTest({ hasPendingAssignment: true }) }))
    ).toEqual(['deployment_active_time_unknown'])
    expect(codesOf(requestOf({ snapshot: snapshotOfTest({ spentKnownMicros: 1_000 }) }))).toEqual([
      'deployment_budget_exceeded'
    ])
  })
})

function openTrial(records: EvaluationRecords, deploymentId: string): string {
  const frozen = freezeDeploymentPlan(planFileOf(deploymentId))
  if (!frozen.ok) {
    throw new Error(JSON.stringify(frozen.reasons))
  }
  const key = deploymentKey(projectKey, deploymentId)
  expect(openDeployment(records, projectKey, frozen.frozen, 300).ok).toBe(true)
  expect(qualifyDeployment(records, key, verdictOf(), reviewer, 400).ok).toBe(true)
  expect(approveLiveTrial(records, key, reviewer, 500, false).ok).toBe(true)
  saveBinding(records)
  return deploymentId
}

const dryRunOf = (
  unitId: string,
  operationId: string,
  verdict: EvaluationVerdict | null = verdictOf()
) => ({
  unitId,
  operationId,
  now: NOW,
  observation: syntheticObservation(verdict ?? verdictOf()),
  hasActiveCorrection: false,
  hostOptedOut: false,
  verdict
})

describe('recorded dry runs', () => {
  it('records once, replays after re-verifying gates and refuses operation conflicts', () => {
    const db = new EvaluationsDb(null)
    onTestFinished(() => db.close())
    const records = readableRecords(db)
    const deploymentId = openTrial(records, 'admission-record-1')
    const key = deploymentKey(projectKey, deploymentId)
    expect(recordDryRunAdmission(records, key, dryRunOf('unit-1', 'op-1'))).toEqual({
      ok: true,
      isNew: true,
      reasons: [],
      remainingCostMicros: 1_000
    })
    expect(recordDryRunAdmission(records, key, dryRunOf('unit-1', 'op-1'))).toMatchObject({
      ok: true,
      isNew: false,
      remainingCostMicros: 1_000
    })
    expect(recordDryRunAdmission(records, key, dryRunOf('unit-2', 'op-1'))).toMatchObject({
      ok: false,
      reasons: [expect.objectContaining({ code: 'deployment_outcome_recorded' })]
    })
    // The dry run assigned and spent nothing.
    expect(loadDeployment(records, key)?.state.assignments).toEqual([])
    expect(loadDeployment(records, key)?.state.spentKnownMicros).toBe(0)
    // Recording an outcome charges once; replay is free and a conflict is refused.
    expect(
      assignUnit(records, key, 'unit-1', reviewer, 600, syntheticObservation(), false).ok
    ).toBe(true)
    const outcome = { kind: 'passed' as const, costMicros: 100 }
    expect(recordOutcome(records, key, 'unit-1', outcome, reviewer, 700).ok).toBe(true)
    expect(recordOutcome(records, key, 'unit-1', outcome, reviewer, 800)).toMatchObject({
      ok: true,
      isNew: false
    })
    expect(
      recordOutcome(records, key, 'unit-1', { kind: 'failed', costMicros: 999 }, reviewer, 900)
    ).toMatchObject({
      ok: false,
      reasons: [expect.objectContaining({ code: 'deployment_outcome_recorded' })]
    })
    expect(loadDeployment(records, key)?.state.spentKnownMicros).toBe(100)
  })

  it('cancels durably and idempotently; the cancelled operation never revives', () => {
    const db = new EvaluationsDb(null)
    onTestFinished(() => db.close())
    const records = readableRecords(db)
    const key = deploymentKey(projectKey, openTrial(records, 'admission-record-2'))
    expect(recordDryRunAdmission(records, key, dryRunOf('unit-1', 'op-1')).ok).toBe(true)
    expect(cancelDryRunAdmission(records, key, 'op-1', 2_100)).toMatchObject({
      ok: true,
      isNew: true
    })
    expect(cancelDryRunAdmission(records, key, 'op-1', 2_200)).toMatchObject({
      ok: true,
      isNew: false
    })
    expect(recordDryRunAdmission(records, key, dryRunOf('unit-1', 'op-1'))).toMatchObject({
      ok: false,
      reasons: [expect.objectContaining({ code: 'deployment_stopped' })]
    })
    expect(recordDryRunAdmission(records, key, dryRunOf('unit-2', 'op-2'))).toMatchObject({
      ok: true,
      isNew: true
    })
  })

  it('refuses a dry run while a live assignment is pending', () => {
    const db = new EvaluationsDb(null)
    onTestFinished(() => db.close())
    const records = readableRecords(db)
    const key = deploymentKey(projectKey, openTrial(records, 'admission-record-3'))
    expect(
      assignUnit(records, key, 'unit-live', reviewer, 600, syntheticObservation(), false).ok
    ).toBe(true)
    expect(recordDryRunAdmission(records, key, dryRunOf('unit-2', 'op-1'))).toMatchObject({
      ok: false,
      reasons: [expect.objectContaining({ code: 'deployment_active_time_unknown' })]
    })
  })

  it('keeps a stopped deployment stopped across a restart, with no cached success', () => {
    const directory = mkdtempSync(join(tmpdir(), 'admission-restart-'))
    const first = new EvaluationsDb(directory)
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
    const records = readableRecords(first)
    const key = deploymentKey(projectKey, openTrial(records, 'admission-restart-1'))
    expect(recordDryRunAdmission(records, key, dryRunOf('unit-1', 'op-1')).ok).toBe(true)
    expect(stopDeployment(records, key, reviewer, 700)).toMatchObject({ ok: true })
    first.close()

    const reopened = new EvaluationsDb(directory)
    const records2 = readableRecords(reopened)
    onTestFinished(() => reopened.close())
    expect(loadDeployment(records2, key)?.state.phase).toBe('stopped')
    expect(
      assignUnit(records2, key, 'unit-2', reviewer, 800, syntheticObservation(), false)
    ).toMatchObject({
      ok: false,
      reasons: [expect.objectContaining({ code: 'deployment_stopped' })]
    })
    // Replaying the pre-stop dry-run operation re-verifies against current state and refuses.
    expect(recordDryRunAdmission(records2, key, dryRunOf('unit-1', 'op-1'))).toMatchObject({
      ok: false,
      reasons: [expect.objectContaining({ code: 'deployment_stopped' })]
    })
    expect(snapshotOf(loadDeployment(records2, key)?.state as DeploymentState).phase).toBe(
      'stopped'
    )
  })

  it('isolates same-named deployments on separate stores', () => {
    const dbA = new EvaluationsDb(null)
    const dbB = new EvaluationsDb(null)
    onTestFinished(() => {
      dbA.close()
      dbB.close()
    })
    const recordsA = readableRecords(dbA)
    const recordsB = readableRecords(dbB)
    const keyA = deploymentKey(projectKey, openTrial(recordsA, 'admission-iso-1'))
    const keyB = deploymentKey(projectKey, openTrial(recordsB, 'admission-iso-1'))
    expect(stopDeployment(recordsA, keyA, reviewer, 700)).toMatchObject({ ok: true })
    expect(
      assignUnit(recordsA, keyA, 'unit-a', reviewer, 800, syntheticObservation(), false)
    ).toMatchObject({
      ok: false
    })
    // The other store, same project and deployment name, is untouched.
    expect(
      assignUnit(recordsB, keyB, 'unit-b', reviewer, 800, syntheticObservation(), false)
    ).toMatchObject({
      ok: true
    })
    expect(recordDryRunAdmission(recordsB, keyB, dryRunOf('unit-c', 'op-b'))).toMatchObject({
      ok: false,
      reasons: [expect.objectContaining({ code: 'deployment_active_time_unknown' })]
    })
  })

  it('refuses on the host opt-out without recording, then admits when it clears', () => {
    const db = new EvaluationsDb(null)
    onTestFinished(() => db.close())
    const records = readableRecords(db)
    const key = deploymentKey(projectKey, openTrial(records, 'admission-record-4'))
    expect(
      recordDryRunAdmission(records, key, { ...dryRunOf('unit-1', 'op-1'), hostOptedOut: true })
    ).toMatchObject({
      ok: false,
      reasons: [expect.objectContaining({ code: 'deployment_disabled' })]
    })
    expect(recordDryRunAdmission(records, key, dryRunOf('unit-1', 'op-1'))).toMatchObject({
      ok: true,
      isNew: true
    })
  })

  it('tombstones a cancel-before-admit with no unit and never revives it', () => {
    const db = new EvaluationsDb(null)
    onTestFinished(() => db.close())
    const records = readableRecords(db)
    const key = deploymentKey(projectKey, openTrial(records, 'admission-record-5'))
    expect(cancelDryRunAdmission(records, key, 'op-never', 2_100)).toMatchObject({
      ok: true,
      isNew: true
    })
    expect(recordDryRunAdmission(records, key, dryRunOf('unit-1', 'op-never'))).toMatchObject({
      ok: false,
      reasons: [expect.objectContaining({ code: 'deployment_stopped' })]
    })
    expect(cancelDryRunAdmission(records, key, 'op-never', 2_200)).toMatchObject({
      ok: true,
      isNew: false
    })
    expect(recordDryRunAdmission(records, key, dryRunOf('unit-2', 'op-never'))).toMatchObject({
      ok: false
    })
  })

  it('refuses a fabricated observation and a replay after the binding is disabled', () => {
    const db = new EvaluationsDb(null)
    onTestFinished(() => db.close())
    const records = readableRecords(db)
    const key = deploymentKey(projectKey, openTrial(records, 'admission-fake-1'))
    const good = dryRunOf('unit-1', 'op-fake-1')
    expect(
      recordDryRunAdmission(records, key, {
        ...good,
        observation: { ...good.observation, bindingDigest: sha('f') }
      })
    ).toMatchObject({
      ok: false,
      reasons: [expect.objectContaining({ code: 'deployment_provider_drift' })]
    })
    // The fabrication recorded nothing: the genuine operation still admits as new.
    expect(recordDryRunAdmission(records, key, good)).toMatchObject({ ok: true, isNew: true })
    expect(recordDryRunAdmission(records, key, good)).toMatchObject({ ok: true, isNew: false })
    saveBinding(records, { ...bindingFixture(), state: 'disabling', disabledAt: 3_000 })
    expect(recordDryRunAdmission(records, key, good)).toMatchObject({
      ok: false,
      reasons: [expect.objectContaining({ code: 'deployment_providers_unknown' })]
    })
  })

  it('blocks at the owner seam while the store is unreachable', () => {
    const db = new EvaluationsDb(null)
    const records = readableRecords(db)
    const key = deploymentKey(projectKey, openTrial(records, 'admission-down-1'))
    db.close()
    expect(() => stopDeployment(records, key, reviewer, 700)).toThrow()
    expect(() => recordDryRunAdmission(records, key, dryRunOf('unit-1', 'op-1'))).toThrow()
    expect(() =>
      assignUnit(records, key, 'unit-1', reviewer, 700, syntheticObservation(), false)
    ).toThrow()
  })
})

describe('host opt-out gate', () => {
  it('holds across database loss and reopening in a new process that never saw the kill', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'admission-gate-db-'))
    const profileDirectory = mkdtempSync(join(tmpdir(), 'admission-gate-profile-'))
    onTestFinished(() => {
      rmSync(directory, { recursive: true, force: true })
      rmSync(profileDirectory, { recursive: true, force: true })
    })
    const first = new EvaluationsDb(directory)
    const records = readableRecords(first)
    const key = deploymentKey(projectKey, openTrial(records, 'admission-gate-1'))
    // Kill lands only in the durable host gate: the database stop never persists.
    expect(
      await writeHostOptOut(profileDirectory, projectKey, 'admission-gate-1', 'owner-1', 700)
    ).toBe(true)
    first.close()

    // New process: fresh gate read from disk, database reopened still saying trial.
    const reopened = new EvaluationsDb(directory)
    const records2 = readableRecords(reopened)
    onTestFinished(() => reopened.close())
    expect(loadDeployment(records2, key)?.state.phase).toBe('trial')
    const optedOut = await readHostOptOut(profileDirectory, projectKey, 'admission-gate-1')
    expect(optedOut).toBe(true)
    expect(
      recordDryRunAdmission(records2, key, {
        ...dryRunOf('unit-1', 'op-1'),
        hostOptedOut: optedOut
      })
    ).toMatchObject({
      ok: false,
      reasons: [expect.objectContaining({ code: 'deployment_disabled' })]
    })
    expect(
      assignUnit(records2, key, 'unit-1', reviewer, 800, syntheticObservation(), optedOut ?? true)
    ).toMatchObject({
      ok: false,
      reasons: [expect.objectContaining({ code: 'deployment_disabled' })]
    })
    // A malformed marker fails closed, never open.
    writeFileSync(
      hostOptOutMarkerPath(profileDirectory, projectKey, 'admission-gate-1'),
      'not json'
    )
    expect(await readHostOptOut(profileDirectory, projectKey, 'admission-gate-1')).toBeNull()
  })

  it('keeps concurrent disables for different deployments and isolates other projects', async () => {
    const profileDirectory = mkdtempSync(join(tmpdir(), 'admission-gate-concurrent-'))
    onTestFinished(() => rmSync(profileDirectory, { recursive: true, force: true }))
    const results = await Promise.all([
      writeHostOptOut(profileDirectory, projectKey, 'admission-a', 'owner-1', 700),
      writeHostOptOut(profileDirectory, projectKey, 'admission-b', 'owner-1', 701),
      writeHostOptOut(profileDirectory, 'project:other', 'admission-a', 'owner-1', 702)
    ])
    expect(results).toEqual([true, true, true])
    expect(await readHostOptOut(profileDirectory, projectKey, 'admission-a')).toBe(true)
    expect(await readHostOptOut(profileDirectory, projectKey, 'admission-b')).toBe(true)
    expect(await readHostOptOut(profileDirectory, 'project:other', 'admission-a')).toBe(true)
    expect(await readHostOptOut(profileDirectory, 'project:other', 'admission-b')).toBe(false)
    expect(await readHostOptOut(profileDirectory, projectKey, 'admission-c')).toBe(false)
    // Re-killing is idempotent and never erases a neighbouring marker.
    expect(await writeHostOptOut(profileDirectory, projectKey, 'admission-a', 'owner-1', 800)).toBe(
      true
    )
    expect(await readHostOptOut(profileDirectory, projectKey, 'admission-b')).toBe(true)
  })

  it('keeps the first marker on repeated disable and refuses every untrusted marker shape', async () => {
    const profileDirectory = mkdtempSync(join(tmpdir(), 'admission-gate-refusals-'))
    onTestFinished(() => rmSync(profileDirectory, { recursive: true, force: true }))
    const markerOf = (deploymentId: string) =>
      hostOptOutMarkerPath(profileDirectory, projectKey, deploymentId)

    // Repeated real disable: both calls confirm, the first writer's marker stands.
    expect(await writeHostOptOut(profileDirectory, projectKey, 'admission-r', 'owner-1', 700)).toBe(
      true
    )
    expect(await writeHostOptOut(profileDirectory, projectKey, 'admission-r', 'owner-2', 800)).toBe(
      true
    )
    const firstMarker = JSON.parse(readFileSync(markerOf('admission-r'), 'utf8')) as {
      by: string
      at: number
    }
    expect(firstMarker).toMatchObject({ by: 'owner-1', at: 700 })

    // Missing profile directory is not an absent marker: fail closed on read and write.
    const missingDirectory = join(profileDirectory, 'gone')
    expect(await readHostOptOut(missingDirectory, projectKey, 'admission-r')).toBeNull()
    expect(await writeHostOptOut(missingDirectory, projectKey, 'admission-r', 'owner-1', 700)).toBe(
      false
    )

    // Dangling symlink at the marker path: never permission, never a claimed write.
    symlinkSync(join(profileDirectory, 'absent-target'), markerOf('admission-dangling'))
    expect(await readHostOptOut(profileDirectory, projectKey, 'admission-dangling')).toBeNull()
    expect(
      await writeHostOptOut(profileDirectory, projectKey, 'admission-dangling', 'owner-1', 700)
    ).toBe(false)

    // A directory where the marker file belongs.
    mkdirSync(markerOf('admission-dir'))
    expect(await readHostOptOut(profileDirectory, projectKey, 'admission-dir')).toBeNull()
    expect(
      await writeHostOptOut(profileDirectory, projectKey, 'admission-dir', 'owner-1', 700)
    ).toBe(false)

    // Malformed content: refused on write instead of being waved through on existence.
    writeFileSync(markerOf('admission-malformed'), 'not json')
    expect(await readHostOptOut(profileDirectory, projectKey, 'admission-malformed')).toBeNull()
    expect(
      await writeHostOptOut(profileDirectory, projectKey, 'admission-malformed', 'owner-1', 700)
    ).toBe(false)

    // Another tuple's valid marker copied here names the wrong deployment: untrusted.
    copyFileSync(markerOf('admission-r'), markerOf('admission-cross'))
    expect(await readHostOptOut(profileDirectory, projectKey, 'admission-cross')).toBeNull()
    expect(
      await writeHostOptOut(profileDirectory, projectKey, 'admission-cross', 'owner-1', 700)
    ).toBe(false)
    expect(await readHostOptOut(profileDirectory, projectKey, 'admission-r')).toBe(true)
  })

  it('denies live store actions on unknown opt-out observation with the actual store', () => {
    const db = new EvaluationsDb(null)
    onTestFinished(() => db.close())
    const records = readableRecords(db)
    const frozen = freezeDeploymentPlan(planFileOf('admission-unknown-gate'))
    if (!frozen.ok) {
      throw new Error(JSON.stringify(frozen.reasons))
    }
    const key = deploymentKey(projectKey, 'admission-unknown-gate')
    expect(openDeployment(records, projectKey, frozen.frozen, 300).ok).toBe(true)
    expect(qualifyDeployment(records, key, verdictOf(), reviewer, 400).ok).toBe(true)
    // Unknown observation refuses approval; the trial replay path stays read-only after.
    expect(approveLiveTrial(records, key, reviewer, 500, null)).toMatchObject({
      ok: false,
      reasons: [expect.objectContaining({ code: 'deployment_disabled' })]
    })
    expect(approveLiveTrial(records, key, reviewer, 500, false)).toMatchObject({ ok: true })
    saveBinding(records)
    expect(approveLiveTrial(records, key, reviewer, 600, null)).toMatchObject({
      ok: true,
      isNew: false
    })
    expect(
      assignUnit(records, key, 'unit-1', reviewer, 700, syntheticObservation(), null)
    ).toMatchObject({
      ok: false,
      reasons: [expect.objectContaining({ code: 'deployment_disabled' })]
    })
    expect(
      assignUnit(records, key, 'unit-1', reviewer, 700, syntheticObservation(), false)
    ).toMatchObject({
      ok: true
    })
  })
})

describe('admission commands', () => {
  const owner: Actor = { kind: 'user', id: 'owner' }
  type Caller = Pick<NonNullable<DatasetContext['invocation']>, 'kind' | 'source'>
  // Each command test gets its own profile directory, created and cleaned up in-test.
  const profileFor = (): string => {
    const directory = mkdtempSync(join(tmpdir(), 'admission-command-profile-'))
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
    return directory
  }
  const callerOf = (caller: Caller, directory: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands use only the caller, the secret store and the profile directory, and public cases need no secrets.
    ({
      invocation: { ...caller, subject: 'owner', projectKeys: [projectKey] },
      profile: { directory: async () => ({ path: directory, generation: 'test' }) }
    }) as unknown as DatasetContext

  const commandFile = (): DeploymentPlanFile => ({
    ...planFileOf('admission-cmd-1'),
    author: { kind: 'agent', id: 'proposer' },
    reviewer: {
      actor: owner,
      decisionId: 'review-1',
      decidedAt: 100,
      expiresAt: 4_102_444_800_000
    }
  })

  it('persists the kill switch through the store and confirms it', async () => {
    const profileDirectory = profileFor()
    const datasets = await openDatasetFixture()
    onTestFinished(() => datasets.db.close())
    const records = openRecords(datasets.db, datasets.vault)
    const withProjectDb: WithProjectDb = async (_projectKey, work) => work(datasets.db)
    const act = (input: object) =>
      changeDeployments(
        callerOf({ kind: 'desktop' }, profileDirectory),
        { projectKey, ...input },
        withProjectDb
      )
    uploads.add(`${projectKey}/admission-cmd-1`, 0, JSON.stringify(commandFile()))
    expect(await act({ action: 'add', uploadId: 'admission-cmd-1' })).toEqual({
      ok: true,
      deploymentId: 'admission-cmd-1'
    })
    expect(await act({ action: 'kill-switch', deploymentId: 'admission-cmd-1' })).toEqual({
      ok: true,
      hostOptOutPersisted: true,
      persistenceUnconfirmed: false
    })
    const key = deploymentKey(projectKey, 'admission-cmd-1')
    expect(loadDeployment(records, key)?.state.phase).toBe('stopped')
    // Idempotent: a second durable stop confirms the same off state.
    expect(await act({ action: 'kill-switch', deploymentId: 'admission-cmd-1' })).toEqual({
      ok: true,
      hostOptOutPersisted: true,
      persistenceUnconfirmed: false
    })
  })

  it('lands the durable host opt-out while the store is down and exposes the unconfirmed database phase', async () => {
    const profileDirectory = profileFor()
    const dbDown: WithProjectDb = async () => {
      throw new Error('db_down')
    }
    expect(
      await changeDeployments(
        callerOf({ kind: 'desktop' }, profileDirectory),
        { projectKey, action: 'kill-switch', deploymentId: 'admission-cmd-1' },
        dbDown
      )
    ).toEqual({ ok: true, hostOptOutPersisted: true, persistenceUnconfirmed: true })
    expect(await readHostOptOut(profileDirectory, projectKey, 'admission-cmd-1')).toBe(true)
  })

  it('never reports a kill as success when the durable gate write itself fails', async () => {
    const brokenProfile = mkdtempSync(join(tmpdir(), 'admission-broken-profile-'))
    onTestFinished(() => rmSync(brokenProfile, { recursive: true, force: true }))
    const caller = callerOf({ kind: 'desktop' }, join(brokenProfile, 'missing-dir', 'nested'))
    const withProjectDb: WithProjectDb = async (_projectKey, work) => work(new EvaluationsDb(null))
    expect(
      await changeDeployments(
        caller,
        { projectKey, action: 'kill-switch', deploymentId: 'admission-cmd-1' },
        withProjectDb
      )
    ).toMatchObject({
      ok: false,
      persistenceUnconfirmed: true,
      hostOptOutPersisted: false
    })
  })

  it('dry-run through the panel fails closed and mutates nothing', async () => {
    const profileDirectory = profileFor()
    const datasets = await openDatasetFixture()
    onTestFinished(() => datasets.db.close())
    const records = openRecords(datasets.db, datasets.vault)
    const withProjectDb: WithProjectDb = async (_projectKey, work) => work(datasets.db)
    const act = (input: object) =>
      changeDeployments(
        callerOf({ kind: 'desktop' }, profileDirectory),
        { projectKey, ...input },
        withProjectDb
      )
    expect(
      await act({
        action: 'dry-run-admit',
        deploymentId: 'admission-unknown',
        unitId: 'unit-1',
        operationId: 'op-x'
      })
    ).toMatchObject({ reasons: [expect.objectContaining({ code: 'deployment_unknown' })] })

    uploads.add(`${projectKey}/admission-cmd-1`, 0, JSON.stringify(commandFile()))
    expect(await act({ action: 'add', uploadId: 'admission-cmd-1' })).toEqual({
      ok: true,
      deploymentId: 'admission-cmd-1'
    })
    const key = deploymentKey(projectKey, 'admission-cmd-1')
    // Persist the exact qualifying verdict in a stored run, as real qualification leaves
    // it, so the panel's findVerdict traces the same digest the snapshot pins.
    const opened = openExperiment(
      records,
      { nature: 'simulated', enforcesLimits: true },
      { projectKey, operationId: 'admission-seed', draft: fixturePlan() },
      1
    )
    if (!opened.ok) {
      throw new Error('experiment_not_opened')
    }
    saveVerdicts(records, projectKey, opened.digest, [verdictOf()], 10)
    saveBinding(records)
    expect(qualifyDeployment(records, key, verdictOf(), owner, 400).ok).toBe(true)
    expect(approveLiveTrial(records, key, owner, 500, false).ok).toBe(true)
    // The panel proves neither an active-correction state nor current providers, so its
    // dry run refuses and records nothing; the execution owner seam decides for real.
    expect(
      await act({
        action: 'dry-run-admit',
        deploymentId: 'admission-cmd-1',
        unitId: 'unit-1',
        operationId: 'op-cmd-1'
      })
    ).toMatchObject({
      reasons: [expect.objectContaining({ code: 'deployment_providers_unknown' })]
    })
    expect(loadDeployment(records, key)?.state.assignments).toEqual([])
    expect(
      recordDryRunAdmission(records, key, {
        unitId: 'unit-1',
        operationId: 'op-owner-1',
        now: NOW,
        observation: syntheticObservation(),
        hasActiveCorrection: false,
        hostOptedOut: false,
        verdict: verdictOf()
      })
    ).toMatchObject({ ok: true, isNew: true, remainingCostMicros: 1_000 })
    expect(loadDeployment(records, key)?.state.assignments).toEqual([])
  })
})
