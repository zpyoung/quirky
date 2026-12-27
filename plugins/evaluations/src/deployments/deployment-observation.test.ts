import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { configurationDigest, type Actor } from '../evidence/evidence-records'
import { evaluationVerdictDigest, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import { fixtureDigest } from '../experiments/experiment-fixtures'
import {
  bindingDigestOf,
  measuredBindingOf,
  saveMeasuredBinding,
  saveMeasuredTrial,
  type MeasuredBinding,
  type MeasuredTrial
} from '../experiments/measured-approval'
import { TRIAL_CONTRACTS, type TrialAccessSupport } from '../experiments/measured-guarantees'
import type { EvaluationRecords } from '../records/evaluation-records'
import { readableRecords } from '../records/readable-records.fixture'
import { EvaluationsDb } from '../store/evaluations-db'
import type { CurrentProviderObservation } from './deployment-observation'
import { mintFixtureObservation } from './deployment-observation.fixture'
import { freezeDeploymentPlan, type DeploymentPlanFile } from './deployment-plan'
import {
  approveLiveTrial,
  assignUnit,
  deploymentKey,
  loadDeployment,
  openDeployment,
  qualifyDeployment,
  recordOutcome,
  rollbackDeployment
} from './deployment-store'

// Synthetic disposable fixtures only: the probe below is a fake host, no session is ever
// launched, and nothing here is measured evidence beyond the fixture verdicts' own shape.
const revision = (id: string) => ({ id, revision: 1, digest: fixtureDigest(id) })
const author: Actor = { kind: 'user', id: 'author-1' }
const reviewer: Actor = { kind: 'user', id: 'owner-1' }
const projectKey = 'folder:/work'
const planDigest = fixtureDigest('plan')

const priorRef = {
  id: 'prior-1',
  configuration: {
    definition: revision('prior-def'),
    contextPolicy: { id: 'handoff-1', revision: 1, digest: fixtureDigest('handoff-policy') }
  },
  parentDigest: fixtureDigest('prior-parent'),
  capabilities: ['tools:read', 'tools:search']
}
const priorDigest = configurationDigest(priorRef.configuration)
const candidateRef = {
  id: 'candidate-1',
  configuration: { definition: revision('candidate-def'), contextPolicy: null },
  parentDigest: priorDigest,
  capabilities: ['tools:read']
}
const candidateDigest = configurationDigest(candidateRef.configuration)

const ALL_CONTRACTS: Readonly<Record<string, number>> = Object.fromEntries(
  TRIAL_CONTRACTS.map((name) => [name, 1])
)
const QUALIFIED: TrialAccessSupport = {
  isolated: true,
  workspaceWrites: 'confined',
  filesOutsideWorkspace: 'denied',
  hardCostCap: true
}

function bindingOf(change: Partial<MeasuredBinding> = {}): MeasuredBinding {
  return {
    ...measuredBindingOf({
      planDigest,
      datasetExperimentId: 'dataset-1',
      agent: 'omp',
      model: 'synthetic-model',
      effort: null,
      costMicros: 1_000,
      activeMs: 60_000,
      probe: { contracts: ALL_CONTRACTS, support: QUALIFIED },
      by: reviewer,
      at: 100,
      expiresAt: 100_000
    }),
    ...change
  }
}

function verdictOf(change: Partial<EvaluationVerdict> = {}): EvaluationVerdict {
  return {
    version: 1,
    id: 'verdict-1',
    experimentId: 'experiment-1',
    planDigest,
    shortlistDigest: null,
    basis: {
      cohort: { projectKey, taskClass: 'bug-fix', risk: 'high' },
      dataset: revision('dataset'),
      partition: 'validation',
      scoring: revision('scoring'),
      environment: fixtureDigest('environment'),
      providers: fixtureDigest('providers'),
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

const SESSION_ID = 'session-fixture-1'
const sessionRowOf = (
  binding: MeasuredBinding,
  change: Partial<MeasuredTrial> = {}
): MeasuredTrial => ({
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
  sessionId: SESSION_ID,
  model: 'synthetic-model',
  phase: 'sealed',
  problem: null,
  spendMicros: 1,
  durationMs: 1,
  inputDigest: fixtureDigest('input'),
  at: 100,
  ...change
})

const planFileOf = (deploymentId: string): DeploymentPlanFile => ({
  format: 'quirky.deployment-plan',
  version: 1,
  deploymentId,
  name: 'Candidate rollout',
  author,
  candidate: candidateRef,
  prior: priorRef,
  scoring: revision('scoring'),
  shortlistDigest: null,
  reviewer: { actor: reviewer, decisionId: 'review-1', decidedAt: 100, expiresAt: 100_000 },
  budget: { currency: 'USD', costMicros: 1_000, activeMs: 60_000 },
  minimumUnits: 5,
  observationWindowMs: 86_400_000,
  liveTrialPercent: 100,
  criticalConstraints: ['permissions']
})

describe('current provider observation', () => {
  let db: EvaluationsDb
  let records: EvaluationRecords
  beforeEach(() => {
    db = new EvaluationsDb(null)
    records = readableRecords(db)
  })
  afterEach(() => db.close())

  const saveBinding = (binding: MeasuredBinding, forProject = projectKey): void => {
    records.transaction(() => {
      saveMeasuredBinding({ records, projectKey: forProject }, 'experiment-1', binding)
      saveMeasuredTrial({ records, projectKey: forProject }, sessionRowOf(binding), true)
    })
  }
  const observe = (change: Partial<Parameters<typeof mintFixtureObservation>[0]> = {}) =>
    mintFixtureObservation({
      records,
      projectKey,
      verdict: verdictOf(),
      sessionId: SESSION_ID,
      observedAt: 500,
      ...change
    })

  it('mints a bound fixture observation only when binding and sealed session stand', () => {
    const binding = bindingOf()
    saveBinding(binding)
    const verdict = verdictOf()
    expect(observe({ verdict })).toEqual({
      ok: true,
      observation: {
        projectKey,
        experimentId: 'experiment-1',
        verdictId: 'verdict-1',
        verdictDigest: evaluationVerdictDigest(verdict),
        planDigest,
        providersDigest: fixtureDigest('providers'),
        bindingDigest: bindingDigestOf(binding),
        agent: 'omp',
        model: 'synthetic-model',
        sessionId: SESSION_ID,
        observedAt: 500
      }
    })
  })

  it('refuses when no binding or a disabled binding leaves no durable fact', () => {
    expect(observe()).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_providers_unknown', subject: 'experiment-1' }]
    })
    saveBinding(bindingOf({ state: 'disabling', disabledAt: 400 }))
    expect(observe()).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_providers_unknown' }]
    })
  })

  it('refuses observations bound to no sealed session under the binding', () => {
    saveBinding(bindingOf())
    expect(observe({ sessionId: 'session-missing' })).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_providers_unknown', subject: 'session-missing' }]
    })
    records.transaction(() =>
      saveMeasuredTrial(
        { records, projectKey },
        sessionRowOf(bindingOf(), {
          sessionId: 'session-spoiled',
          phase: 'spoiled',
          problem: 'spoiled'
        }),
        true
      )
    )
    expect(observe({ sessionId: 'session-spoiled' })).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_providers_unknown', subject: 'session-spoiled' }]
    })
  })

  it('refuses a changed plan and verdicts that were never measured launches', () => {
    saveBinding(bindingOf())
    expect(
      observe({ verdict: verdictOf({ planDigest: fixtureDigest('other-plan') }) })
    ).toMatchObject({
      ok: false,
      reasons: [{ code: 'measured_plan_changed' }]
    })
    expect(observe({ verdict: verdictOf({ nature: 'simulated' }) })).toMatchObject({
      ok: false,
      reasons: [{ code: 'evidence_simulated' }]
    })
    expect(observe({ verdict: verdictOf({ origin: 'recorded' }) })).toMatchObject({
      ok: false,
      reasons: [{ code: 'evidence_recorded' }]
    })
    const noProviders = verdictOf()
    expect(
      observe({
        verdict: { ...noProviders, basis: { ...noProviders.basis, providers: null } }
      })
    ).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_providers_unknown', subject: 'verdict-1' }]
    })
  })

  it('refuses minting under another project than the binding project', () => {
    saveBinding(bindingOf(), 'folder:/other')
    expect(observe()).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_providers_unknown', subject: 'experiment-1' }]
    })
  })
})

describe('execution-boundary rollout on bound observations', () => {
  let db: EvaluationsDb
  let records: EvaluationRecords
  beforeEach(() => {
    db = new EvaluationsDb(null)
    records = readableRecords(db)
  })
  afterEach(() => db.close())

  const saveBinding = (binding: MeasuredBinding, forProject = projectKey): void => {
    records.transaction(() => {
      saveMeasuredBinding({ records, projectKey: forProject }, 'experiment-1', binding)
      saveMeasuredTrial({ records, projectKey: forProject }, sessionRowOf(binding), true)
    })
  }

  async function trialReady(deploymentId: string, forProject = projectKey) {
    saveBinding(bindingOf(), forProject)
    const frozen = freezeDeploymentPlan(planFileOf(deploymentId))
    if (!frozen.ok) {
      throw new Error(JSON.stringify(frozen.reasons))
    }
    const key = deploymentKey(forProject, deploymentId)
    expect(openDeployment(records, forProject, frozen.frozen, 200)).toMatchObject({ ok: true })
    expect(qualifyDeployment(records, key, verdictOf(), reviewer, 300)).toMatchObject({ ok: true })
    expect(approveLiveTrial(records, key, reviewer, 400, false)).toMatchObject({ ok: true })
    const minted = mintFixtureObservation({
      records,
      projectKey: forProject,
      verdict: verdictOf(),
      sessionId: SESSION_ID,
      observedAt: 450
    })
    if (!minted.ok) {
      throw new Error(JSON.stringify(minted.reasons))
    }
    return { key, observation: minted.observation }
  }

  it('pins each unit on the minted observation and stops on the seeded third-use failure', async () => {
    const { key, observation } = await trialReady('deployment-third')
    expect(loadDeployment(records, key)?.state.selectionDigest).toBe(candidateDigest)
    for (const [index, kind] of [
      [1, 'passed'],
      [2, 'passed']
    ] as const) {
      expect(
        assignUnit(records, key, `unit-${index}`, reviewer, 500 + index, observation, false)
      ).toMatchObject({
        ok: true,
        assignment: { arm: 'candidate', providersDigest: fixtureDigest('providers') }
      })
      expect(
        recordOutcome(records, key, `unit-${index}`, { kind, costMicros: 1 }, reviewer, 510 + index)
      ).toMatchObject({ ok: true })
    }
    expect(assignUnit(records, key, 'unit-3', reviewer, 520, observation, false)).toMatchObject({
      ok: true,
      assignment: { arm: 'candidate' }
    })
    expect(
      recordOutcome(records, key, 'unit-3', { kind: 'critical', costMicros: 5 }, reviewer, 530)
    ).toMatchObject({ ok: true })
    expect(loadDeployment(records, key)?.state).toMatchObject({
      phase: 'stopped',
      selectionDigest: priorDigest,
      spentKnownMicros: 7,
      stopReason: { code: 'deployment_critical_regression', subject: 'unit-3' }
    })
    expect(assignUnit(records, key, 'unit-4', reviewer, 540, observation, false)).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_stopped' }]
    })
    expect(
      recordOutcome(records, key, 'unit-3', { kind: 'critical', costMicros: 5 }, reviewer, 550)
    ).toMatchObject({ ok: true })
    expect(
      recordOutcome(records, key, 'unit-3', { kind: 'passed', costMicros: 5 }, reviewer, 560)
    ).toMatchObject({ ok: false, reasons: [{ code: 'deployment_outcome_recorded' }] })
    expect(loadDeployment(records, key)?.state.spentKnownMicros).toBe(7)
  })

  it('refuses fake, other-project, equal-digest-drifted and expired observations at admission', async () => {
    const { key, observation } = await trialReady('deployment-guards')
    const fake: CurrentProviderObservation = { ...observation, bindingDigest: 'f'.repeat(64) }
    expect(assignUnit(records, key, 'unit-fake', reviewer, 500, fake, false)).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_provider_drift', subject: 'f'.repeat(64) }]
    })
    expect(loadDeployment(records, key)?.state.assignments).toEqual([])
    expect(
      assignUnit(
        records,
        key,
        'unit-pin',
        reviewer,
        505,
        { ...observation, providersDigest: '9'.repeat(64) },
        false
      )
    ).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_provider_drift', subject: '9'.repeat(64) }]
    })
    expect(
      assignUnit(
        records,
        key,
        'unit-session',
        reviewer,
        506,
        { ...observation, sessionId: 'session-unknown' },
        false
      )
    ).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_provider_drift', subject: 'session-unknown' }]
    })
    expect(loadDeployment(records, key)?.state.assignments).toEqual([])

    // Another project deployment with the same verdict: the observation minted for
    // projectKey does not cross, and its binding lookup finds nothing under the other key.
    const other = await trialReady('deployment-other-project', 'folder:/other')
    expect(
      assignUnit(records, other.key, 'unit-cross', reviewer, 500, observation, false)
    ).toMatchObject({ ok: false, reasons: [{ code: 'deployment_provider_drift' }] })
    expect(
      assignUnit(records, key, 'unit-cross', reviewer, 500, other.observation, false)
    ).toMatchObject({ ok: false, reasons: [{ code: 'deployment_provider_drift' }] })

    // Equal providers pin, different binding behind it: replace the stored binding with
    // another model after minting, and the recomputed digest no longer matches.
    const driftedBinding = bindingOf({ model: 'other-model', at: 460 })
    saveBinding(driftedBinding)
    expect(assignUnit(records, key, 'unit-drift', reviewer, 510, observation, false)).toMatchObject(
      {
        ok: false,
        reasons: [{ code: 'deployment_provider_drift', subject: observation.bindingDigest }]
      }
    )
    saveBinding(bindingOf())

    // Expiry at admission: a binding minted while live refuses once its approval lapses.
    saveBinding(bindingOf({ expiresAt: 600 }))
    expect(
      assignUnit(records, key, 'unit-expired', reviewer, 700, observation, false)
    ).toMatchObject({
      ok: false,
      reasons: [{ code: 'measured_approval_expired' }]
    })
    expect(loadDeployment(records, key)?.state.phase).toBe('trial')
    expect(loadDeployment(records, key)?.state.assignments).toEqual([])
    // Invalid times never pass, at either the decision clock or the observation stamp.
    expect(
      assignUnit(records, key, 'unit-nan-now', reviewer, Number.NaN, observation, false)
    ).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_providers_unknown' }]
    })
    expect(
      assignUnit(
        records,
        key,
        'unit-nan-observed',
        reviewer,
        800,
        { ...observation, observedAt: Number.NaN },
        false
      )
    ).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_providers_unknown' }]
    })
    expect(
      assignUnit(
        records,
        key,
        'unit-inf-observed',
        reviewer,
        800,
        { ...observation, observedAt: Number.POSITIVE_INFINITY },
        false
      )
    ).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_providers_unknown' }]
    })
    expect(loadDeployment(records, key)?.state.assignments).toEqual([])
  })

  it('keeps delayed usage visible after explicit manual rollback, across a restart', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'deployment-observation-restart-'))
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
    db.close()
    db = new EvaluationsDb(directory)
    records = readableRecords(db)
    const { key, observation } = await trialReady('deployment-late')
    expect(assignUnit(records, key, 'unit-late', reviewer, 500, observation, false)).toMatchObject({
      ok: true,
      assignment: { arm: 'candidate' }
    })
    expect(rollbackDeployment(records, key, reviewer, 510)).toMatchObject({ ok: true, isNew: true })
    expect(rollbackDeployment(records, key, reviewer, 520)).toMatchObject({
      ok: true,
      isNew: false
    })
    expect(loadDeployment(records, key)?.state).toMatchObject({
      phase: 'rolled-back',
      selectionDigest: priorDigest
    })
    expect(
      recordOutcome(records, key, 'unit-late', { kind: 'critical', costMicros: 7 }, reviewer, 530)
    ).toMatchObject({ ok: true })
    expect(loadDeployment(records, key)?.state.assignments[0].outcome).toMatchObject({
      kind: 'critical',
      afterRollback: true
    })

    db.close()
    db = new EvaluationsDb(directory)
    records = readableRecords(db)
    expect(assignUnit(records, key, 'unit-late', reviewer, 600, null, false)).toMatchObject({
      ok: true,
      isNew: false,
      assignment: { arm: 'candidate' }
    })
    expect(
      recordOutcome(records, key, 'unit-late', { kind: 'critical', costMicros: 7 }, reviewer, 610)
    ).toMatchObject({ ok: true })
    expect(loadDeployment(records, key)?.state).toMatchObject({
      phase: 'rolled-back',
      spentKnownMicros: 7,
      selectionDigest: priorDigest
    })
    expect(assignUnit(records, key, 'unit-new', reviewer, 620, observation, false)).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_stopped' }]
    })
  })
})
