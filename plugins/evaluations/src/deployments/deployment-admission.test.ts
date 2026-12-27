import { describe, expect, it, onTestFinished } from 'vitest'
import { openDatasetFixture } from '../contracts/dataset-fixture'
import type { DatasetContext, WithProjectDb } from '../dataset/dataset-commands'
import { uploads } from '../dataset/dataset-commands'
import { configurationDigest, type Actor } from '../evidence/evidence-records'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { openRecords } from '../records/sealed-records'
import { readableRecords } from '../records/readable-records.fixture'
import { EvaluationsDb } from '../store/evaluations-db'
import {
  admissionKeyOf,
  createDeploymentAdmission,
  deploymentAdmission,
  liveAdmissionKey,
  type AdmissionRequest,
  type AdmissionSnapshot
} from './deployment-admission'
import { changeDeployments } from './deployment-commands'
import {
  freezeDeploymentPlan,
  type DeploymentPlan,
  type DeploymentPlanFile
} from './deployment-plan'
import {
  approveLiveTrial,
  assignUnit,
  deploymentKey,
  openDeployment,
  qualifyDeployment,
  rollbackDeployment
} from './deployment-store'

const sha = (character: string): string => character.repeat(64)
const revision = (id: string, character: string) => ({ id, revision: 1, digest: sha(character) })
const author: Actor = { kind: 'user', id: 'author-1' }
const reviewer: Actor = { kind: 'user', id: 'owner-1' }
const providers = sha('5')
const NOW = 2_000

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
  plan: planOf(),
  phase: 'trial',
  qualified: true,
  liveApprovedAt: 900,
  spentKnownMicros: 250,
  providersDigest: providers,
  ...change
})

let sequence = 0
function requestOf(change: Partial<AdmissionRequest> = {}): AdmissionRequest {
  sequence += 1
  return {
    admissionKey: liveAdmissionKey('project:shop', 'admission-1'),
    deploymentId: 'admission-1',
    unitId: 'unit-1',
    operationId: `op-${sequence}`,
    now: NOW,
    providersNow: providers,
    hasActiveCorrection: false,
    verdict: verdictOf(),
    snapshot: snapshotOfTest(),
    ...change
  }
}

const codesOf = (request: AdmissionRequest, gate = createDeploymentAdmission()) =>
  gate.admit(request).reasons.map(({ code }) => code)

describe('dry-run admission', () => {
  it('admits one unit, replays it idempotently and refuses a second pending unit', () => {
    const gate = createDeploymentAdmission()
    const first = requestOf()
    expect(gate.admit(first)).toEqual({
      ok: true,
      isNew: true,
      reasons: [],
      remainingCostMicros: 750
    })
    // Reconnect replay: same operation, same decision, budget untouched by the dry run.
    expect(gate.admit(first)).toEqual({
      ok: true,
      isNew: false,
      reasons: [],
      remainingCostMicros: 750
    })
    expect(codesOf(requestOf({ unitId: 'unit-2' }), gate)).toEqual([
      'deployment_active_time_unknown'
    ])
  })

  it('refuses while a correction is active or unknown, and on unknown clock or providers', () => {
    expect(codesOf(requestOf({ hasActiveCorrection: true }))).toEqual([
      'deployment_active_correction'
    ])
    expect(codesOf(requestOf({ hasActiveCorrection: null }))).toEqual([
      'deployment_active_correction'
    ])
    expect(codesOf(requestOf({ now: null }))).toEqual(['deployment_active_time_unknown'])
    expect(codesOf(requestOf({ providersNow: null }))).toEqual(['deployment_providers_unknown'])
    expect(codesOf(requestOf({ providersNow: sha('9') }))).toEqual(['deployment_provider_drift'])
  })

  it('refuses rejected, stale, unapproved and expired evidence', () => {
    expect(codesOf(requestOf({ verdict: verdictOf({ outcome: 'rejected' }) }))).toContain(
      'verdict_not_eligible'
    )
    expect(codesOf(requestOf({ verdict: verdictOf({ outcome: 'inconclusive' }) }))).toContain(
      'verdict_not_eligible'
    )
    const stale = verdictOf()
    stale.basis = { ...stale.basis, scoring: revision('scoring', 'f') }
    expect(codesOf(requestOf({ verdict: stale }))).toContain('deployment_scoring_changed')
    expect(codesOf(requestOf({ now: 100_001 }))).toContain('deployment_approval_expired')
    expect(codesOf(requestOf({ snapshot: snapshotOfTest({ qualified: false }) }))).toEqual([
      'deployment_not_qualified'
    ])
    expect(
      codesOf(requestOf({ snapshot: snapshotOfTest({ phase: 'shadow', liveApprovedAt: null }) }))
    ).toEqual(['deployment_not_approved'])
    expect(codesOf(requestOf({ verdict: null }))).toEqual(['deployment_unknown'])
    expect(codesOf(requestOf({ snapshot: null }))).toEqual(['deployment_unknown'])
  })

  it('refuses rolled-back snapshots and exhausted budgets without spending', () => {
    expect(codesOf(requestOf({ snapshot: snapshotOfTest({ phase: 'rolled-back' }) }))).toEqual([
      'deployment_stopped'
    ])
    expect(codesOf(requestOf({ snapshot: snapshotOfTest({ spentKnownMicros: 1_000 }) }))).toEqual([
      'deployment_budget_exceeded'
    ])
  })

  it('cancels idempotently: the cancelled operation never admits, a fresh one may', () => {
    const gate = createDeploymentAdmission()
    const first = requestOf()
    expect(gate.admit(first).ok).toBe(true)
    expect(gate.cancel(first.admissionKey, first.operationId)).toEqual({ ok: true, isNew: true })
    expect(gate.cancel(first.admissionKey, first.operationId)).toEqual({ ok: true, isNew: false })
    expect(codesOf(first, gate)).toEqual(['deployment_stopped'])
    const next = requestOf({ unitId: 'unit-2', snapshot: first.snapshot })
    expect(gate.admit(next)).toMatchObject({ ok: true, remainingCostMicros: 750 })
  })

  it('stays off while the database snapshot is unavailable', () => {
    const gate = createDeploymentAdmission()
    const request = requestOf({ snapshot: null })
    gate.disable(request.admissionKey)
    expect(gate.isDisabled(request.admissionKey)).toBe(true)
    expect(gate.admit(request).reasons.map(({ code }) => code)).toEqual(['deployment_disabled'])
  })
})

describe('kill latch in the store', () => {
  it('blocks new live assignments at once but never unpins a recorded arm', () => {
    const db = new EvaluationsDb(null)
    onTestFinished(() => db.close())
    const records = readableRecords(db)
    const key = deploymentKey('project:shop', 'admission-latch-1')
    const frozen = freezeDeploymentPlan(planFileOf('admission-latch-1'))
    if (!frozen.ok) {
      throw new Error(JSON.stringify(frozen.reasons))
    }
    expect(openDeployment(records, 'project:shop', frozen.frozen, 300).ok).toBe(true)
    expect(qualifyDeployment(records, key, verdictOf(), reviewer, 400).ok).toBe(true)
    expect(approveLiveTrial(records, key, reviewer, 500).ok).toBe(true)
    const pinned = assignUnit(records, key, 'unit-pinned', reviewer, 600, providers)
    expect(pinned.ok && pinned.assignment.arm === 'candidate').toBe(true)

    deploymentAdmission.disable(admissionKeyOf(key))
    expect(assignUnit(records, key, 'unit-after-off', reviewer, 700, providers)).toMatchObject({
      ok: false,
      reasons: [expect.objectContaining({ code: 'deployment_disabled' })]
    })
    // Replaying the pinned unit stays read-only and finds its arm.
    expect(assignUnit(records, key, 'unit-pinned', reviewer, 800, providers)).toMatchObject({
      ok: true,
      assignment: { arm: 'candidate' }
    })
  })

  it('latches on rollback without enabling anything', () => {
    const db = new EvaluationsDb(null)
    onTestFinished(() => db.close())
    const records = readableRecords(db)
    const key = deploymentKey('project:shop', 'admission-latch-2')
    const frozen = freezeDeploymentPlan(planFileOf('admission-latch-2'))
    if (!frozen.ok) {
      throw new Error(JSON.stringify(frozen.reasons))
    }
    expect(openDeployment(records, 'project:shop', frozen.frozen, 300).ok).toBe(true)
    expect(rollbackDeployment(records, key, reviewer, 400)).toEqual({ ok: true, isNew: true })
    expect(deploymentAdmission.isDisabled(admissionKeyOf(key))).toBe(true)
    expect(rollbackDeployment(records, key, reviewer, 500)).toEqual({ ok: true, isNew: false })
  })
})

describe('admission commands', () => {
  type Caller = Pick<NonNullable<DatasetContext['invocation']>, 'kind' | 'source'>
  const callerOf = (caller: Caller) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands use only the caller and the secret store, and public cases need no secrets.
    ({
      invocation: { ...caller, subject: 'owner', projectKeys: ['project:shop'] }
    }) as unknown as DatasetContext

  it('latches the kill switch before any database is opened', async () => {
    const dbDown: WithProjectDb = async () => {
      throw new Error('db_down')
    }
    const result = await changeDeployments(
      callerOf({ kind: 'desktop' }),
      { projectKey: 'project:shop', action: 'kill-switch', deploymentId: 'admission-db-down-1' },
      dbDown
    )
    expect(result).toEqual({ ok: true, isDisabled: true })
    expect(
      deploymentAdmission.isDisabled(liveAdmissionKey('project:shop', 'admission-db-down-1'))
    ).toBe(true)
  })

  it('dry-run admission through the command fails closed and mutates nothing', async () => {
    const datasets = await openDatasetFixture()
    onTestFinished(() => datasets.db.close())
    const records = openRecords(datasets.db, datasets.vault)
    const withProjectDb: WithProjectDb = async (_projectKey, work) => work(datasets.db)
    const act = (input: object) =>
      changeDeployments(
        callerOf({ kind: 'desktop' }),
        { projectKey: 'project:shop', ...input },
        withProjectDb
      )

    // Unknown deployment: no snapshot, no admission, no enabling.
    expect(
      await act({
        action: 'dry-run-admit',
        deploymentId: 'admission-unknown',
        unitId: 'unit-1',
        operationId: 'op-x',
        hasActiveCorrection: false
      })
    ).toMatchObject({ reasons: [expect.objectContaining({ code: 'deployment_unknown' })] })

    // A qualified, live-approved deployment still fails closed here: the qualifying verdict
    // was seeded at store level, cannot be re-read through the experiment store by this path,
    // and a missing verdict is unknown evidence, never an admission.
    const ownerReviewer: Actor = { kind: 'user', id: 'owner' }
    const file: DeploymentPlanFile = {
      ...planFileOf('admission-cmd-1'),
      author: { kind: 'agent', id: 'proposer' },
      reviewer: {
        actor: ownerReviewer,
        decisionId: 'review-1',
        decidedAt: 100,
        expiresAt: 4_102_444_800_000
      }
    }
    uploads.add('project:shop/admission-cmd-1', 0, JSON.stringify(file))
    expect(await act({ action: 'add', uploadId: 'admission-cmd-1' })).toEqual({
      ok: true,
      deploymentId: 'admission-cmd-1'
    })
    const key = deploymentKey('project:shop', 'admission-cmd-1')
    expect(qualifyDeployment(records, key, verdictOf(), ownerReviewer, 400).ok).toBe(true)
    expect(approveLiveTrial(records, key, ownerReviewer, 500).ok).toBe(true)
    expect(
      await act({
        action: 'dry-run-admit',
        deploymentId: 'admission-cmd-1',
        unitId: 'unit-1',
        operationId: 'op-cmd-1',
        hasActiveCorrection: false
      })
    ).toMatchObject({ reasons: [expect.objectContaining({ code: 'deployment_unknown' })] })
    // Nothing was assigned or spent by the dry run.
    expect(assignUnit(records, key, 'unit-1', ownerReviewer, 600, providers)).toMatchObject({
      ok: true
    })
  })
})
