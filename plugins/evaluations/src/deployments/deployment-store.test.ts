import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { configurationDigest, type Actor } from '../evidence/evidence-records'
import { evaluationVerdictDigest } from '../evidence/evaluation-verdict'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { fixtureDigest, fixturePlan, scored } from '../experiments/experiment-fixtures'
import {
  bindingDigestOf,
  measuredBindingOf,
  saveMeasuredBinding,
  saveMeasuredTrial
} from '../experiments/measured-approval'
import { TRIAL_CONTRACTS, type TrialAccessSupport } from '../experiments/measured-guarantees'
import { openRun } from '../experiments/experiment-run'
import { storedVerdicts } from '../experiments/experiment-results'
import { advanceExperiment, openExperiment } from '../experiments/experiment-runner'
import { ScriptedTrials } from '../experiments/scripted-trials.fixture'
import type { EvaluationRecords } from '../records/evaluation-records'
import { readableRecords } from '../records/readable-records.fixture'
import { EvaluationsDb } from '../store/evaluations-db'
import {
  freezeDeploymentPlan,
  type DeploymentPlanFile,
  type FrozenDeployment
} from './deployment-plan'
import {
  approveLiveTrial,
  assignUnit,
  deploymentKey,
  loadDeployment,
  openDeployment,
  qualifyDeployment,
  recordOutcome,
  rollbackDeployment,
  stopDeployment
} from './deployment-store'
import type { CurrentProviderObservation } from './deployment-observation'
import { qualificationBlockers } from './qualification'

const revision = (id: string) => ({ id, revision: 1, digest: fixtureDigest(id) })
const author: Actor = { kind: 'user', id: 'author-1' }
const reviewer: Actor = { kind: 'user', id: 'owner-1' }

// Synthetic fixtures: a fake-probe binding chain for store tests, never measured evidence.
// Tests that expect a live assignment must save the matching binding first (`saveBinding`).
const SYNTHETIC_SUPPORT: TrialAccessSupport = {
  isolated: true,
  workspaceWrites: 'confined',
  filesOutsideWorkspace: 'denied',
  hardCostCap: true
}
const bindingFixture = () =>
  measuredBindingOf({
    planDigest: fixtureDigest('plan'),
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
  projectKey: 'folder:/work',
  experimentId: verdict.experimentId,
  verdictId: verdict.id,
  verdictDigest: evaluationVerdictDigest(verdict),
  planDigest: verdict.planDigest,
  providersDigest: verdict.basis.providers ?? fixtureDigest('providers'),
  bindingDigest: bindingDigestOf(bindingFixture()),
  agent: 'omp',
  model: 'synthetic-model',
  sessionId: 'session-fixture-1',
  observedAt: 0
})
const saveBinding = (store: EvaluationRecords): void => {
  store.transaction(() => {
    const binding = bindingFixture()
    saveMeasuredBinding({ records: store, projectKey: 'folder:/work' }, 'experiment-1', binding)
    saveMeasuredTrial(
      { records: store, projectKey: 'folder:/work' },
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
        inputDigest: fixtureDigest('input'),
        at: 100
      },
      true
    )
  })
}

const candidateRef = {
  id: 'candidate-1',
  configuration: { definition: revision('candidate-def'), contextPolicy: null },
  parentDigest: '',
  capabilities: ['tools:read']
}
const priorRef = {
  id: 'prior-1',
  configuration: { definition: revision('prior-def'), contextPolicy: null },
  parentDigest: fixtureDigest('prior-parent'),
  capabilities: ['tools:read', 'tools:search']
}
const priorDigest = configurationDigest(priorRef.configuration)
const candidateDigest = configurationDigest(candidateRef.configuration)

function planFile(change: Partial<DeploymentPlanFile> = {}): DeploymentPlanFile {
  return {
    format: 'quirky.deployment-plan',
    version: 1,
    deploymentId: 'deployment-1',
    name: 'Candidate rollout',
    author,
    candidate: { ...candidateRef, parentDigest: priorDigest },
    prior: priorRef,
    scoring: revision('scoring'),
    shortlistDigest: null,
    reviewer: { actor: reviewer, decisionId: 'review-1', decidedAt: 100, expiresAt: 100_000 },
    budget: { currency: 'USD', costMicros: 1_000, activeMs: 60_000 },
    minimumUnits: 5,
    observationWindowMs: 86_400_000,
    liveTrialPercent: 50,
    criticalConstraints: ['permissions'],
    ...change
  }
}

const frozenPlan = (change: Partial<DeploymentPlanFile> = {}): FrozenDeployment => {
  const frozen = freezeDeploymentPlan(planFile(change))
  if (!frozen.ok) {
    throw new Error(JSON.stringify(frozen.reasons))
  }
  return frozen.frozen
}

function verdictOf(change: Partial<EvaluationVerdict> = {}): EvaluationVerdict {
  return {
    version: 1,
    id: 'verdict-1',
    experimentId: 'experiment-1',
    planDigest: fixtureDigest('plan'),
    shortlistDigest: null,
    basis: {
      cohort: { projectKey: 'folder:/work', taskClass: 'bug-fix', risk: 'high' },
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

describe('freezing a deployment plan', () => {
  it('refuses self approval, a changed parent, new capabilities and a no-change candidate', () => {
    const codes = (change: Partial<DeploymentPlanFile>) => {
      const frozen = freezeDeploymentPlan(planFile(change))
      return frozen.ok ? [] : frozen.reasons.map(({ code, subject }) => `${code}:${subject}`)
    }
    expect(codes({ author: reviewer })).toEqual(['deployment_self_approved:review-1'])
    expect(
      codes({
        candidate: { ...candidateRef, parentDigest: fixtureDigest('elsewhere') }
      })
    ).toEqual(['deployment_parent_changed:candidate-1'])
    expect(
      codes({
        candidate: {
          ...candidateRef,
          parentDigest: priorDigest,
          capabilities: ['tools:read', 'tools:write']
        }
      })
    ).toEqual(['deployment_capability_expanded:tools:write'])
    expect(
      codes({
        candidate: {
          ...candidateRef,
          parentDigest: priorDigest,
          configuration: priorRef.configuration
        }
      })
    ).toEqual(['deployment_no_change:candidate-1'])
    expect(codes({})).toEqual([])
  })
})

describe('qualification', () => {
  const codesOf = (verdict: EvaluationVerdict, frozen = frozenPlan(), now = 200) =>
    qualificationBlockers(frozen.plan, verdict, now).map(({ code }) => code)

  it('accepts only measured, launched, eligible holdout-grade evidence on the pinned candidate', () => {
    expect(codesOf(verdictOf())).toEqual([])
    expect(codesOf(verdictOf({ nature: 'simulated' }))).toEqual(['evidence_simulated'])
    expect(codesOf(verdictOf({ origin: 'recorded' }))).toEqual(['evidence_recorded'])
    expect(
      codesOf(
        verdictOf({
          basis: { ...verdictOf().basis, providers: null }
        })
      )
    ).toEqual(['deployment_providers_unknown'])
    expect(codesOf(verdictOf({ outcome: 'inconclusive' }))).toEqual(['verdict_not_eligible'])
    expect(
      codesOf(
        verdictOf({
          basis: { ...verdictOf().basis, partition: 'development' }
        })
      )
    ).toEqual(['deployment_partition_not_qualified'])
    expect(codesOf(verdictOf(), frozenPlan(), 200_000)).toEqual(['deployment_approval_expired'])
    expect(
      codesOf(
        verdictOf({
          coverage: { units: 2, plannedPairs: 10, completePairs: 10, omittedPairs: 0 }
        })
      )
    ).toEqual(['sample_below_minimum'])
    expect(codesOf(verdictOf({ evaluator: author }))).toEqual([
      'deployment_evaluator_not_independent'
    ])
    expect(
      codesOf(
        verdictOf({
          candidate: {
            configurationDigest: candidateDigest,
            constraints: [{ id: 'permissions', status: 'failed', reason: null }],
            measurements: {}
          }
        })
      )
    ).toEqual(['deployment_critical_constraint'])
    // A required constraint with no entry at all is unknown, never a pass.
    expect(
      codesOf(
        verdictOf({
          candidate: { configurationDigest: candidateDigest, constraints: [], measurements: {} }
        })
      )
    ).toEqual(['deployment_critical_constraint'])
    expect(
      codesOf(
        verdictOf({
          basis: { ...verdictOf().basis, scoring: revision('other-scoring') }
        })
      )
    ).toEqual(['deployment_scoring_changed'])
  })

  it('requires the untouched holdout for a shortlisted candidate', () => {
    const frozen = frozenPlan({ shortlistDigest: fixtureDigest('shortlist') })
    expect(codesOf(verdictOf(), frozen)).toEqual([
      'deployment_shortlist_changed',
      'deployment_partition_not_qualified'
    ])
    const holdout = verdictOf({
      shortlistDigest: fixtureDigest('shortlist'),
      basis: { ...verdictOf().basis, partition: 'holdout' }
    })
    expect(codesOf(holdout, frozen)).toEqual([])
  })
})

describe('shadow, trial and rollback', () => {
  let db: EvaluationsDb
  let records: EvaluationRecords
  beforeEach(() => {
    db = new EvaluationsDb(null)
    records = readableRecords(db)
  })
  afterEach(() => db.close())

  it('shadows without live effect, pins assignments, stops on critical and rolls back once', () => {
    const frozen = frozenPlan()
    const key = deploymentKey('folder:/work', 'deployment-1')
    expect(openDeployment(records, 'folder:/work', frozen, 200)).toMatchObject({
      ok: true,
      isNew: true
    })
    expect(openDeployment(records, 'folder:/work', frozen, 201)).toMatchObject({
      ok: true,
      isNew: false
    })
    const other = frozenPlan({ name: 'Changed' })
    expect(openDeployment(records, 'folder:/work', other, 202)).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_changed' }]
    })

    saveBinding(records)
    const shadowed = assignUnit(records, key, 'run-1', reviewer, 300, null, false)
    expect(shadowed).toMatchObject({ ok: true, assignment: { arm: 'shadow' } })
    expect(
      recordOutcome(records, key, 'run-1', { kind: 'disagree', costMicros: 10 }, reviewer, 310)
    ).toMatchObject({ ok: true })
    expect(loadDeployment(records, key)?.state).toMatchObject({
      phase: 'shadow',
      selectionDigest: priorDigest,
      spentKnownMicros: 10
    })

    expect(approveLiveTrial(records, key, reviewer, 320, false)).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_not_qualified' }]
    })
    expect(
      qualifyDeployment(records, key, verdictOf({ nature: 'simulated' }), reviewer, 330)
    ).toMatchObject({ ok: false, reasons: [{ code: 'evidence_simulated' }] })
    expect(qualifyDeployment(records, key, verdictOf(), author, 340)).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_not_reviewer' }]
    })
    expect(qualifyDeployment(records, key, verdictOf(), reviewer, 350)).toMatchObject({
      ok: true,
      isNew: true
    })
    expect(approveLiveTrial(records, key, reviewer, 360, false)).toMatchObject({
      ok: true,
      isNew: true
    })

    const arms = new Set<string>()
    for (let index = 0; index < 40; index += 1) {
      const assigned = assignUnit(
        records,
        key,
        `run-trial-${index}`,
        reviewer,
        400 + index,
        syntheticObservation(),
        false
      )
      // Every admission is asserted, and each unit completes before the next is admitted:
      // pending live work reserves the allowance, so admissions must not outrun outcomes.
      expect(assigned.ok).toBe(true)
      if (assigned.ok) {
        arms.add(assigned.assignment.arm)
        expect(
          recordOutcome(
            records,
            key,
            `run-trial-${index}`,
            { kind: 'passed', costMicros: 0 },
            reviewer,
            400 + index
          )
        ).toMatchObject({ ok: true })
      }
    }
    expect(arms).toEqual(new Set(['candidate', 'baseline']))
    const pinned = assignUnit(records, key, 'run-trial-0', reviewer, 999, null, false)
    expect(pinned).toMatchObject({ ok: true, isNew: false })

    // Critical trajectory: a pending live unit blocks the next admission, its critical
    // outcome stops the deployment and restores the prior selection.
    expect(
      assignUnit(records, key, 'run-critical', reviewer, 450, syntheticObservation(), false)
    ).toMatchObject({ ok: true })
    expect(
      assignUnit(records, key, 'run-blocked', reviewer, 460, syntheticObservation(), false)
    ).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_active_time_unknown' }]
    })
    expect(
      recordOutcome(
        records,
        key,
        'run-critical',
        { kind: 'critical', costMicros: 5 },
        reviewer,
        500
      )
    ).toMatchObject({ ok: true })
    expect(loadDeployment(records, key)?.state).toMatchObject({
      phase: 'stopped',
      selectionDigest: priorDigest,
      stopReason: { code: 'deployment_critical_regression', subject: 'run-critical' }
    })
    expect(assignUnit(records, key, 'run-new', reviewer, 510, null, false)).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_stopped' }]
    })

    expect(rollbackDeployment(records, key, reviewer, 520)).toMatchObject({ ok: true, isNew: true })
    expect(rollbackDeployment(records, key, reviewer, 530)).toMatchObject({
      ok: true,
      isNew: false
    })
    // Rollback restores the approved prior selection and starts no new spending under the candidate.
    expect(loadDeployment(records, key)?.state.selectionDigest).toBe(priorDigest)
    expect(
      assignUnit(records, key, 'run-after-rollback', reviewer, 535, null, false)
    ).toMatchObject({
      ok: false
    })
    // Late trajectory, on its own deployment: a pending admitted unit, explicit rollback,
    // then its late outcome — kept, marked after the rollback, and charged exactly once.
    const lateKey = deploymentKey('folder:/work', 'deployment-late')
    expect(
      openDeployment(records, 'folder:/work', frozenPlan({ deploymentId: 'deployment-late' }), 600)
    ).toMatchObject({ ok: true })
    expect(qualifyDeployment(records, lateKey, verdictOf(), reviewer, 610)).toMatchObject({
      ok: true
    })
    expect(approveLiveTrial(records, lateKey, reviewer, 620, false)).toMatchObject({ ok: true })
    expect(
      assignUnit(records, lateKey, 'run-late', reviewer, 630, syntheticObservation(), false)
    ).toMatchObject({ ok: true })
    expect(rollbackDeployment(records, lateKey, reviewer, 640)).toMatchObject({
      ok: true,
      isNew: true
    })
    expect(
      recordOutcome(records, lateKey, 'run-late', { kind: 'passed', costMicros: 7 }, reviewer, 650)
    ).toMatchObject({ ok: true })
    expect(
      recordOutcome(records, lateKey, 'run-late', { kind: 'passed', costMicros: 7 }, reviewer, 660)
    ).toMatchObject({ ok: true })
    const state = loadDeployment(records, lateKey)?.state
    expect(state?.phase).toBe('rolled-back')
    expect(state?.spentKnownMicros).toBe(7)
    expect(state?.assignments.find(({ unitId }) => unitId === 'run-late')?.outcome).toMatchObject({
      kind: 'passed',
      costMicros: 7,
      afterRollback: true
    })
    expect(state?.events.map(({ type }) => type)).toContain('rolled-back')
  })

  it('persists its stop when approval expires or the window closes', () => {
    // Opening pin: evidence measured under other providers than the pinned ones cannot
    // qualify, and the refusal neither stops the shadow deployment nor moves its units.
    const driftKey = deploymentKey('folder:/work', 'deployment-drift')
    const providersA = fixtureDigest('providers-a')
    expect(
      openDeployment(
        records,
        'folder:/work',
        frozenPlan({ deploymentId: 'deployment-drift' }),
        200,
        providersA
      )
    ).toMatchObject({ ok: true, isNew: true })
    expect(assignUnit(records, driftKey, 'run-a', reviewer, 300, null, false)).toMatchObject({
      ok: true,
      assignment: { arm: 'shadow', providersDigest: null }
    })
    expect(qualifyDeployment(records, driftKey, verdictOf(), reviewer, 310)).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_provider_drift' }]
    })
    expect(loadDeployment(records, driftKey)?.state).toMatchObject({
      phase: 'shadow',
      selectionDigest: priorDigest,
      qualified: null
    })
    expect(assignUnit(records, driftKey, 'run-a', reviewer, 330, null, false)).toMatchObject({
      ok: true,
      isNew: false,
      assignment: { arm: 'shadow' }
    })
    // Only one deployment per prior selection and scoring may be active: stop this one
    // so the expiry and window scenarios below open as the single authority in turn.
    expect(stopDeployment(records, driftKey, reviewer, 340)).toMatchObject({ ok: true })

    // Expiry: no new assignment after the reviewer's approval runs out.
    const expiryKey = deploymentKey('folder:/work', 'deployment-expiry')
    openDeployment(records, 'folder:/work', frozenPlan({ deploymentId: 'deployment-expiry' }), 200)
    expect(
      assignUnit(records, expiryKey, 'run-late', reviewer, 100_001, null, false)
    ).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_approval_expired' }]
    })
    expect(loadDeployment(records, expiryKey)?.state).toMatchObject({
      phase: 'stopped',
      stopReason: { code: 'deployment_approval_expired' }
    })

    // Window: a live trial takes no new units after its observation window.
    const windowKey = deploymentKey('folder:/work', 'deployment-window')
    openDeployment(
      records,
      'folder:/work',
      frozenPlan({ deploymentId: 'deployment-window', observationWindowMs: 1_000 }),
      200
    )
    qualifyDeployment(records, windowKey, verdictOf(), reviewer, 300)
    approveLiveTrial(records, windowKey, reviewer, 1_000, false)
    saveBinding(records)
    expect(
      assignUnit(
        records,
        windowKey,
        'run-in-window',
        reviewer,
        2_000,
        syntheticObservation(),
        false
      )
    ).toMatchObject({
      ok: true
    })
    expect(
      assignUnit(
        records,
        windowKey,
        'run-after-window',
        reviewer,
        2_001,
        syntheticObservation(),
        false
      )
    ).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_window_closed' }]
    })
    expect(loadDeployment(records, windowKey)?.state).toMatchObject({
      phase: 'stopped',
      selectionDigest: priorDigest,
      stopReason: { code: 'deployment_window_closed' }
    })
    expect(
      assignUnit(records, windowKey, 'run-in-window', reviewer, 9_999, null, false)
    ).toMatchObject({
      ok: true,
      isNew: false
    })
  })

  it('keeps a scripted experiment verdict simulated, so it can never qualify', async () => {
    const plan = fixturePlan()
    const opened = openExperiment(
      records,
      { nature: 'simulated', enforcesLimits: true },
      { projectKey: 'folder:/work', operationId: 'scripted', draft: plan },
      1
    )
    if (!opened.ok) {
      throw new Error('experiment_not_opened')
    }
    const run = openRun(records, opened.key)?.run
    if (!run) {
      throw new Error('experiment_not_opened')
    }
    const workers = new ScriptedTrials(run.frozen)
    workers.scriptOf = ({ armId }) => ({
      result: scored(armId === plan.candidates[0].armId ? 1 : 0)
    })
    const ports = {
      launcher: workers,
      scorer: workers,
      evaluator: { kind: 'plugin' as const, id: 'evaluator' }
    }
    for (let step = 0; step < 200; step += 1) {
      workers.now += 15_000
      if (
        (await advanceExperiment(records, ports, run.key, {
          now: () => workers.now,
          deadline: Infinity
        })) === 'closed'
      ) {
        break
      }
    }
    const [verdict] = storedVerdicts(records, 'folder:/work', run.frozen.digest)
    if (!verdict) {
      throw new Error('no_verdict')
    }
    expect(verdict.nature).toBe('simulated')

    const frozen = frozenPlan({
      candidate: {
        id: plan.candidates[0].armId,
        configuration: plan.candidates[0].candidate.configuration,
        parentDigest: configurationDigest(plan.baseline.candidate.configuration),
        capabilities: []
      },
      prior: {
        id: plan.baseline.armId,
        configuration: plan.baseline.candidate.configuration,
        parentDigest: plan.baseline.candidate.parentDigest,
        capabilities: []
      },
      minimumUnits: 1
    })
    expect(qualificationBlockers(frozen.plan, verdict, 200).map(({ code }) => code)).toContain(
      'evidence_simulated'
    )
  })

  it('pins providers at qualification; shadow needs none, live assigns need the observation', () => {
    const key = deploymentKey('folder:/work', 'deployment-pinned')
    openDeployment(records, 'folder:/work', frozenPlan({ deploymentId: 'deployment-pinned' }), 200)
    expect(qualifyDeployment(records, key, verdictOf(), reviewer, 300)).toMatchObject({ ok: true })
    expect(loadDeployment(records, key)?.state.providersDigest).toBe(fixtureDigest('providers'))
    // Shadow is non-acting: it stays usable with no observation recorded.
    expect(assignUnit(records, key, 'run-shadow', reviewer, 310, null, false)).toMatchObject({
      ok: true,
      assignment: { arm: 'shadow', providersDigest: null }
    })
    expect(approveLiveTrial(records, key, reviewer, 320, false)).toMatchObject({ ok: true })
    // A live assignment without a bound observation is refused, but the deployment is not
    // stopped; retrying once the binding stands on file pins it.
    expect(assignUnit(records, key, 'run-1', reviewer, 330, null, false)).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_providers_unknown' }]
    })
    expect(loadDeployment(records, key)?.state.phase).toBe('trial')
    // A fabricated observation with no binding on file is refused the same way: admission
    // recomputes identity from durable records, claimed fields alone prove nothing.
    expect(
      assignUnit(records, key, 'run-1', reviewer, 335, syntheticObservation(), false)
    ).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_providers_unknown' }]
    })
    saveBinding(records)
    expect(
      assignUnit(records, key, 'run-1', reviewer, 340, syntheticObservation(), false)
    ).toMatchObject({ ok: true })
    // Pending live work reserves the allowance: no second live unit beside it.
    expect(
      assignUnit(records, key, 'run-2', reviewer, 350, syntheticObservation(), false)
    ).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_active_time_unknown' }]
    })
    expect(
      recordOutcome(records, key, 'run-1', { kind: 'passed', costMicros: 1 }, reviewer, 360)
    ).toMatchObject({ ok: true })
    expect(
      assignUnit(records, key, 'run-2', reviewer, 370, syntheticObservation(), false)
    ).toMatchObject({ ok: true })
  })

  it('refuses evidence measured under other providers than the pinned ones', () => {
    const key = deploymentKey('folder:/work', 'deployment-mismatch')
    expect(
      openDeployment(
        records,
        'folder:/work',
        frozenPlan({ deploymentId: 'deployment-mismatch' }),
        200,
        fixtureDigest('providers-a')
      )
    ).toMatchObject({ ok: true })
    expect(qualifyDeployment(records, key, verdictOf(), reviewer, 310)).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_provider_drift' }]
    })
    expect(loadDeployment(records, key)?.state.qualified).toBeNull()
  })

  it('refuses qualification after stop; agents cannot stop, the author as user can', () => {
    const key = deploymentKey('folder:/work', 'deployment-stopped-first')
    const stranger: Actor = { kind: 'agent', id: 'stranger' }
    openDeployment(
      records,
      'folder:/work',
      frozenPlan({ deploymentId: 'deployment-stopped-first' }),
      200
    )
    expect(stopDeployment(records, key, stranger, 300)).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_not_reviewer' }]
    })
    expect(rollbackDeployment(records, key, stranger, 310)).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_not_reviewer' }]
    })
    // The author acting as the user at the machine is the project owner here: stopping
    // runaway work must never be blocked for them.
    expect(stopDeployment(records, key, author, 320)).toMatchObject({ ok: true, isNew: true })
    expect(qualifyDeployment(records, key, verdictOf(), reviewer, 330)).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_stopped' }]
    })
    expect(rollbackDeployment(records, key, author, 340)).toMatchObject({ ok: true, isNew: true })
    expect(rollbackDeployment(records, key, reviewer, 350)).toMatchObject({
      ok: true,
      isNew: false
    })
  })

  it('refuses to reopen the same plan under a different pinned provider', () => {
    const frozen = frozenPlan({ deploymentId: 'deployment-reopen' })
    const providersA = fixtureDigest('providers-a')
    const providersB = fixtureDigest('providers-b')
    expect(openDeployment(records, 'folder:/work', frozen, 200, providersA)).toMatchObject({
      ok: true,
      isNew: true
    })
    expect(openDeployment(records, 'folder:/work', frozen, 210, providersA)).toMatchObject({
      ok: true,
      isNew: false
    })
    expect(openDeployment(records, 'folder:/work', frozen, 220, providersB)).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_provider_drift' }]
    })
    expect(openDeployment(records, 'folder:/work', frozen, 230)).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_provider_drift' }]
    })
  })

  it('admits one active authority per scoped cohort', () => {
    const keyA = deploymentKey('folder:/work', 'deployment-a')
    openDeployment(records, 'folder:/work', frozenPlan({ deploymentId: 'deployment-a' }), 200)
    expect(
      openDeployment(records, 'folder:/work', frozenPlan({ deploymentId: 'deployment-b' }), 210)
    ).toMatchObject({ ok: false, reasons: [{ code: 'deployment_competing' }] })
    // A different project is a different scope.
    expect(
      openDeployment(
        records,
        'folder:/elsewhere',
        frozenPlan({ deploymentId: 'deployment-b' }),
        220
      )
    ).toMatchObject({ ok: true })
    // A differing candidate for the same prior selection and scoring is a competing owner too.
    const otherCandidate = {
      ...candidateRef,
      id: 'candidate-2',
      configuration: { definition: revision('candidate2-def'), contextPolicy: null },
      parentDigest: priorDigest
    }
    expect(
      openDeployment(
        records,
        'folder:/work',
        frozenPlan({ deploymentId: 'deployment-c', candidate: otherCandidate }),
        225
      )
    ).toMatchObject({ ok: false, reasons: [{ code: 'deployment_competing' }] })
    expect(stopDeployment(records, keyA, reviewer, 230)).toMatchObject({ ok: true })
    expect(
      openDeployment(records, 'folder:/work', frozenPlan({ deploymentId: 'deployment-b' }), 240)
    ).toMatchObject({ ok: true, isNew: true })
  })

  it('replays the exact original open after qualification; pins stay separate', () => {
    const frozen = frozenPlan({ deploymentId: 'deployment-original' })
    const key = deploymentKey('folder:/work', 'deployment-original')
    expect(openDeployment(records, 'folder:/work', frozen, 200)).toMatchObject({
      ok: true,
      isNew: true
    })
    expect(qualifyDeployment(records, key, verdictOf(), reviewer, 300)).toMatchObject({ ok: true })
    // Qualification pinned the verdict providers; the original (null) open pin is unchanged,
    // so the exact original open replays idempotently and any other pin is refused.
    expect(loadDeployment(records, key)?.state.providersDigest).toBe(fixtureDigest('providers'))
    expect(openDeployment(records, 'folder:/work', frozen, 310)).toMatchObject({
      ok: true,
      isNew: false
    })
    expect(
      openDeployment(records, 'folder:/work', frozen, 320, fixtureDigest('providers'))
    ).toMatchObject({ ok: false, reasons: [{ code: 'deployment_provider_drift' }] })
    expect(loadDeployment(records, key)?.state.providersDigest).toBe(fixtureDigest('providers'))
  })

  it('stops when retained evidence exhausts the active-time allowance', () => {
    const key = deploymentKey('folder:/work', 'deployment-active')
    openDeployment(
      records,
      'folder:/work',
      frozenPlan({
        deploymentId: 'deployment-active',
        budget: { currency: 'USD', costMicros: 1_000_000, activeMs: 100 }
      }),
      200
    )
    expect(assignUnit(records, key, 'run-1', reviewer, 1_000, null, false)).toMatchObject({
      ok: true
    })
    expect(
      recordOutcome(records, key, 'run-1', { kind: 'passed', costMicros: 1 }, reviewer, 1_150)
    ).toMatchObject({ ok: true })
    const state = loadDeployment(records, key)?.state
    expect(state).toMatchObject({
      phase: 'stopped',
      stopReason: { code: 'deployment_budget_exceeded', subject: '150' }
    })
    expect(state?.assignments[0].outcome).toMatchObject({ kind: 'passed', costMicros: 1 })
    expect(assignUnit(records, key, 'run-2', reviewer, 1_160, null, false)).toMatchObject({
      ok: false,
      reasons: [{ code: 'deployment_stopped' }]
    })
  })

  it('retains evidence but stops when active time cannot be verified', () => {
    const key = deploymentKey('folder:/work', 'deployment-skewed')
    openDeployment(records, 'folder:/work', frozenPlan({ deploymentId: 'deployment-skewed' }), 200)
    expect(assignUnit(records, key, 'run-1', reviewer, 1_000, null, false)).toMatchObject({
      ok: true
    })
    expect(
      recordOutcome(records, key, 'run-1', { kind: 'passed', costMicros: 1 }, reviewer, 900)
    ).toMatchObject({ ok: true })
    const state = loadDeployment(records, key)?.state
    expect(state).toMatchObject({
      phase: 'stopped',
      stopReason: { code: 'deployment_active_time_unknown' }
    })
    expect(state?.assignments[0].outcome).toMatchObject({ kind: 'passed', costMicros: 1 })
  })
})
