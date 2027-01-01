import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { openDatasetFixture } from '../contracts/dataset-fixture'
import type { DatasetContext, WithProjectDb } from '../dataset/dataset-commands'
import { uploads } from '../dataset/dataset-commands'
import { configurationDigest, type Actor } from '../evidence/evidence-records'
import { evaluationVerdictDigest, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import { fixtureDigest, fixturePlan } from '../experiments/experiment-fixtures'
import {
  bindingDigestOf,
  measuredBindingOf,
  saveMeasuredBinding,
  saveMeasuredTrial
} from '../experiments/measured-approval'
import { TRIAL_CONTRACTS, type TrialAccessSupport } from '../experiments/measured-guarantees'
import { openExperiment, saveVerdicts } from '../experiments/experiment-runner'
import { openRecords } from '../records/sealed-records'
import { invalidateFrontiers } from '../search/frontier-store'
import { changeDeployments, readDeployments } from './deployment-commands'
import { assignUnit, deploymentKey } from './deployment-store'
import type { CurrentProviderObservation } from './deployment-observation'
import type { DeploymentPlanFile } from './deployment-plan'

const projectKey = 'project:shop'
type Caller = Pick<NonNullable<DatasetContext['invocation']>, 'kind' | 'source'>
const callerOf = (caller: Caller) => {
  // Per-caller profile directory, created and cleaned up inside the running test.
  const profileDirectory = mkdtempSync(join(tmpdir(), 'deployment-commands-profile-'))
  onTestFinished(() => rmSync(profileDirectory, { recursive: true, force: true }))
  return {
    invocation: { ...caller, subject: 'owner', projectKeys: [projectKey] },
    profile: { directory: async () => ({ path: profileDirectory, generation: 'test' }) }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands use only the caller, the secret store and the profile directory, and public cases need no secrets.
  } as unknown as DatasetContext
}

const owner: Actor = { kind: 'user', id: 'owner' }

// Synthetic fixtures: a fake-probe binding chain for command tests, never measured evidence.
const SYNTHETIC_SUPPORT: TrialAccessSupport = {
  isolated: true,
  workspaceWrites: 'confined',
  filesOutsideWorkspace: 'denied',
  hardCostCap: true
}
const bindingFixture = (verdict: EvaluationVerdict) =>
  measuredBindingOf({
    planDigest: verdict.planDigest,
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
    by: owner,
    at: 100,
    expiresAt: 4_102_444_800_000
  })
const syntheticObservation = (verdict: EvaluationVerdict): CurrentProviderObservation => ({
  projectKey,
  experimentId: verdict.experimentId,
  verdictId: verdict.id,
  verdictDigest: evaluationVerdictDigest(verdict),
  planDigest: verdict.planDigest,
  providersDigest: verdict.basis.providers ?? fixtureDigest('providers'),
  bindingDigest: bindingDigestOf(bindingFixture(verdict)),
  agent: 'omp',
  model: 'synthetic-model',
  sessionId: 'session-fixture-1',
  observedAt: 0
})
const plan = fixturePlan()
const candidateDigest = configurationDigest(plan.candidates[0].candidate.configuration)
const priorDigest = configurationDigest(plan.baseline.candidate.configuration)

const deploymentFile = (): DeploymentPlanFile => ({
  format: 'quirky.deployment-plan',
  version: 1,
  deploymentId: 'deployment-1',
  name: 'Candidate rollout',
  author: { kind: 'agent', id: 'proposer' },
  candidate: {
    id: plan.candidates[0].armId,
    configuration: plan.candidates[0].candidate.configuration,
    parentDigest: priorDigest,
    capabilities: []
  },
  prior: {
    id: plan.baseline.armId,
    configuration: plan.baseline.candidate.configuration,
    parentDigest: plan.baseline.candidate.parentDigest,
    capabilities: []
  },
  scoring: { id: 'scoring', revision: 1, digest: fixtureDigest('scoring') },
  shortlistDigest: null,
  reviewer: { actor: owner, decisionId: 'review-1', decidedAt: 100, expiresAt: 4_102_444_800_000 },
  budget: { currency: 'USD', costMicros: 100_000, activeMs: 3_600_000 },
  minimumUnits: 1,
  observationWindowMs: 86_400_000,
  liveTrialPercent: 50,
  criticalConstraints: []
})

function verdictOf(change: Partial<EvaluationVerdict> = {}): EvaluationVerdict {
  return {
    version: 1,
    id: 'verdict-1',
    experimentId: 'experiment-1',
    planDigest: fixtureDigest('plan'),
    shortlistDigest: null,
    basis: {
      ...plan.basis,
      cohort: { ...plan.basis.cohort, projectKey }
    },
    nature: 'measured',
    origin: 'launched',
    outcome: 'eligible',
    candidate: { configurationDigest: candidateDigest, constraints: [], measurements: {} },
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

async function open() {
  const datasets = await openDatasetFixture()
  const { db, vault } = datasets
  onTestFinished(() => db.close())
  const records = openRecords(db, vault)
  const withProjectDb: WithProjectDb = async (_projectKey, work) => work(db)
  return {
    ...datasets,
    records,
    read: (input: object, caller: Caller = { kind: 'desktop' }) =>
      readDeployments(callerOf(caller), { projectKey, ...input }, withProjectDb),
    act: (input: object, caller: Caller = { kind: 'desktop' }) =>
      changeDeployments(callerOf(caller), { projectKey, ...input }, withProjectDb)
  }
}

it('qualifies only measured launched evidence, then trials and rolls back, through the plugin', async () => {
  const { act, read, records } = await open()
  uploads.add(`${projectKey}/upload-1`, 0, JSON.stringify(deploymentFile()))
  expect(await act({ action: 'add', uploadId: 'upload-1' })).toEqual({
    ok: true,
    deploymentId: 'deployment-1'
  })
  expect(await read({ view: 'list' })).toMatchObject({
    count: 1,
    deployments: [{ deploymentId: 'deployment-1', phase: 'shadow' }]
  })

  // An experiment run exists, so its stored verdicts are reachable by ID.
  const opened = openExperiment(
    records,
    { nature: 'simulated', enforcesLimits: true },
    { projectKey, operationId: 'seed-run', draft: plan },
    1
  )
  if (!opened.ok) {
    throw new Error('experiment_not_opened')
  }
  const simulated = verdictOf({
    id: 'verdict-simulated',
    nature: 'simulated',
    planDigest: opened.digest
  })
  const measured = verdictOf({ id: 'verdict-measured', planDigest: opened.digest })
  saveVerdicts(records, projectKey, opened.digest, [simulated, measured], 10)

  expect(
    await act({ action: 'qualify', deploymentId: 'deployment-1', verdictId: 'verdict-simulated' })
  ).toMatchObject({ reasons: [{ code: 'evidence_simulated' }] })
  expect(await read({ view: 'deployment', deploymentId: 'deployment-1' })).toMatchObject({
    phase: 'shadow',
    qualified: null
  })

  expect(
    await act({ action: 'qualify', deploymentId: 'deployment-1', verdictId: 'verdict-measured' })
  ).toEqual({ ok: true })
  expect(await act({ action: 'approve-live', deploymentId: 'deployment-1' })).toEqual({ ok: true })
  // This command path cannot verify which provider is available today: a new live assignment
  // is unavailable here, with no mutation, whatever digest the request forges.
  expect(
    await act({
      action: 'assign',
      deploymentId: 'deployment-1',
      unitId: 'run-1',
      providersDigest: fixtureDigest('forged-providers')
    })
  ).toMatchObject({ reasons: [{ code: 'deployment_live_assignment_unavailable' }] })
  expect(await read({ view: 'deployment', deploymentId: 'deployment-1' })).toMatchObject({
    assignmentCount: 0
  })
  // The store-level execution owner, holding a bound observation rechecked against the
  // binding on file, pins the unit; replaying it through the command finds the same arm.
  records.transaction(() => {
    saveMeasuredBinding({ records, projectKey }, measured.experimentId, bindingFixture(measured))
    saveMeasuredTrial(
      { records, projectKey },
      {
        version: 1,
        experimentId: measured.experimentId,
        sendOperationId: 'send-1',
        trialOperationId: 'trial-1',
        ordinal: 0,
        caseId: 'case-1',
        armId: 'candidate-1',
        repeat: 1,
        workspaceId: 'workspace-1',
        bindingDigest: bindingDigestOf(bindingFixture(measured)),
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
  expect(
    assignUnit(
      records,
      deploymentKey(projectKey, 'deployment-1'),
      'run-1',
      owner,
      Date.now(),
      syntheticObservation(measured),
      false
    )
  ).toMatchObject({ ok: true })
  expect(
    await act({
      action: 'assign',
      deploymentId: 'deployment-1',
      unitId: 'run-1',
      providersDigest: null
    })
  ).toMatchObject({ ok: true })
  expect(
    await act({
      action: 'record-outcome',
      deploymentId: 'deployment-1',
      unitId: 'run-1',
      kind: 'passed',
      costMicros: 10
    })
  ).toEqual({ ok: true })
  expect(await act({ action: 'rollback', deploymentId: 'deployment-1' })).toEqual({ ok: true })
  expect(await read({ view: 'deployment', deploymentId: 'deployment-1' })).toMatchObject({
    phase: 'rolled-back',
    isCandidateSelected: false,
    spentKnownMicros: 10
  })
  expect(await read({ view: 'list' }, { kind: 'paired-device' })).toMatchObject({ count: 1 })
})

it('neither qualifies nor approves a result that was withdrawn in the trade-offs', async () => {
  const { act, records } = await open()
  const opened = openExperiment(
    records,
    { nature: 'simulated', enforcesLimits: true },
    { projectKey, operationId: 'seed-run', draft: plan },
    1
  )
  if (!opened.ok) {
    throw new Error('experiment_not_opened')
  }
  const measured = verdictOf({ id: 'verdict-measured', planDigest: opened.digest })
  saveVerdicts(records, projectKey, opened.digest, [measured], 10)
  const qualify = { action: 'qualify', verdictId: 'verdict-measured' }
  uploads.add(`${projectKey}/upload-1`, 0, JSON.stringify(deploymentFile()))
  await act({ action: 'add', uploadId: 'upload-1' })
  expect(await act({ ...qualify, deploymentId: 'deployment-1' })).toEqual({ ok: true })
  invalidateFrontiers(records, projectKey, {
    kind: 'candidate-withdrawn',
    subject: candidateDigest,
    at: 30
  })
  expect(await act({ action: 'approve-live', deploymentId: 'deployment-1' })).toMatchObject({
    reasons: [{ code: 'withdrawn', subject: 'verdict-measured' }]
  })
  await act({ action: 'stop', deploymentId: 'deployment-1' })
  uploads.add(
    `${projectKey}/upload-2`,
    0,
    JSON.stringify({ ...deploymentFile(), deploymentId: 'deployment-2' })
  )
  await act({ action: 'add', uploadId: 'upload-2' })
  expect(await act({ ...qualify, deploymentId: 'deployment-2' })).toMatchObject({
    reasons: [{ code: 'withdrawn', subject: 'verdict-measured' }]
  })
})

it('refuses a plan file whose reviewer is not the person adding it', async () => {
  const { act, read } = await open()
  const forged = deploymentFile()
  forged.reviewer = {
    ...forged.reviewer,
    actor: { kind: 'user', id: 'somebody-else' }
  }
  uploads.add(`${projectKey}/upload-forged`, 0, JSON.stringify(forged))
  expect(await act({ action: 'add', uploadId: 'upload-forged' })).toMatchObject({
    reasons: [{ code: 'deployment_reviewer_not_caller' }]
  })
  expect(await read({ view: 'list' })).toMatchObject({ count: 0 })
})

it('refuses acting calls that are not the trusted local desktop owner', async () => {
  const { act } = await open()
  const agentSourced: Caller = {
    kind: 'desktop',
    source: { agent: 'a', session: 's', workspace: 'w' }
  }
  await expect(
    act({ action: 'rollback', deploymentId: 'deployment-1' }, agentSourced)
  ).rejects.toThrow('scope_denied')
  await expect(
    act({ action: 'stop', deploymentId: 'deployment-1' }, { kind: 'paired-device' })
  ).rejects.toThrow('scope_denied')
  await expect(
    act({ action: 'assign', deploymentId: 'deployment-1', unitId: 'run-1' }, agentSourced)
  ).rejects.toThrow('scope_denied')
})
