import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { openDatasetFixture } from '../contracts/dataset-fixture'
import { uploads, type DatasetContext, type WithProjectDb } from '../dataset/dataset-commands'
import {
  configurationDigest,
  type Actor,
  type CandidateRef,
  type RevisionRef
} from '../evidence/evidence-records'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { fixturePlan } from '../experiments/experiment-fixtures'
import { openExperiment, saveVerdicts } from '../experiments/experiment-runner'
import { openRecords } from '../records/sealed-records'
import type { EvaluationRecords } from '../records/evaluation-records'
import { EvaluationsDb } from '../store/evaluations-db'
import { changeFrontiers } from '../search/frontier-commands'
import { frontierEntriesFrom, type FrontierRules } from '../search/frontier-records'
import { publishFrontier } from '../search/frontier-store'
import { changeDeployments, readDeployments } from './deployment-commands'
import { assignUnit, deploymentKey, loadDeployment } from './deployment-store'
import type { DeploymentPlanFile } from './deployment-plan'

const projectKey = 'project:shop'
const owner: Actor = { kind: 'user', id: 'owner' }
const sha = (character: string): string => character.repeat(64)
const rev = (id: string, character: string): RevisionRef => ({
  id,
  revision: 1,
  digest: sha(character)
})
const priorRef: CandidateRef = {
  id: 'prior-1',
  configuration: { definition: rev('prior-def', 'a'), contextPolicy: null },
  parentDigest: sha('0'),
  capabilities: ['tools:read']
}
const priorDigest = configurationDigest(priorRef.configuration)
const candidateRef: CandidateRef = {
  id: 'candidate-1',
  configuration: { definition: rev('candidate-def', 'b'), contextPolicy: null },
  parentDigest: priorDigest,
  capabilities: ['tools:read']
}
const candidateDigest = configurationDigest(candidateRef.configuration)
const otherRef: CandidateRef = {
  id: 'other-1',
  configuration: { definition: rev('other-def', 'c'), contextPolicy: null },
  parentDigest: priorDigest,
  capabilities: ['tools:read']
}
const otherDigest = configurationDigest(otherRef.configuration)
const regressRef: CandidateRef = {
  id: 'regress-1',
  configuration: { definition: rev('regress-def', 'd'), contextPolicy: null },
  parentDigest: priorDigest,
  capabilities: ['tools:read']
}
const regressDigest = configurationDigest(regressRef.configuration)
const inconclusiveRef: CandidateRef = {
  id: 'inconclusive-1',
  configuration: { definition: rev('inconclusive-def', '7'), contextPolicy: null },
  parentDigest: priorDigest,
  capabilities: ['tools:read']
}
const inconclusiveDigest = configurationDigest(inconclusiveRef.configuration)
const scoring = rev('scoring', 'e')
const providers = sha('5')

const rulesOf = (): FrontierRules => ({
  version: 1,
  id: 'frontier-1',
  basis: {
    cohort: { projectKey, taskClass: 'bug-fix', risk: 'high' },
    dataset: rev('dataset', '2'),
    partition: 'validation',
    scoring,
    environment: sha('4'),
    providers,
    resourceLimits: sha('6')
  },
  nature: 'measured',
  origin: 'launched',
  metrics: [
    {
      id: 'recall',
      unit: 'share',
      direction: 'maximize',
      tolerance: 0,
      limit: null,
      category: 'quality',
      range: { min: 0, max: 1 }
    },
    {
      id: 'cost',
      unit: 'usd-micros',
      direction: 'minimize',
      tolerance: 0,
      limit: null,
      category: 'cost',
      range: null
    },
    {
      id: 'time',
      unit: 'ms',
      direction: 'minimize',
      tolerance: 0,
      limit: null,
      category: 'latency',
      range: null
    }
  ],
  constraints: ['permissions'],
  minimumUnits: 30,
  uncertainty: 'supported-only',
  fixedAt: 5
})

const measured = (value: number, unit: string, id: string) => ({
  value,
  unit,
  uncertainty: { low: value, high: value },
  samples: 40,
  reason: null,
  evidence: [{ id, digest: null }]
})

type VerdictChange = {
  outcome?: EvaluationVerdict['outcome']
  permission?: 'passed' | 'failed'
  nature?: EvaluationVerdict['nature']
}

function verdictOf(
  digest: string,
  [recall, cost, time]: [number, number, number],
  id: string,
  change: VerdictChange = {}
): EvaluationVerdict {
  return {
    version: 1,
    id,
    experimentId: 'experiment-1',
    planDigest: sha('9'),
    shortlistDigest: null,
    basis: rulesOf().basis,
    nature: change.nature ?? 'measured',
    origin: 'launched',
    outcome: change.outcome ?? 'eligible',
    candidate: {
      configurationDigest: digest,
      constraints: [{ id: 'permissions', status: change.permission ?? 'passed', reason: null }],
      measurements: {
        recall: measured(recall, 'share', id),
        cost: measured(cost, 'usd-micros', id),
        time: measured(time, 'ms', id)
      }
    },
    baseline: {
      configurationDigest: priorDigest,
      constraints: [{ id: 'permissions', status: 'passed', reason: null }],
      measurements: {
        recall: measured(0.85, 'share', id),
        cost: measured(5_000_000, 'usd-micros', id),
        time: measured(900_000, 'ms', id)
      }
    },
    effects: {},
    coverage: { units: 40, plannedPairs: 40, completePairs: 40, omittedPairs: 0 },
    reasons: [],
    evidenceIds: [id],
    evaluator: { kind: 'plugin', id: 'evaluator-1' },
    startedAt: 6,
    decidedAt: 10
  }
}

type Caller = { kind: 'desktop' }
const callerOf = (caller: Caller) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands use only the caller and the secret store, and public cases need no secrets.
  ({
    invocation: { ...caller, subject: 'owner', projectKeys: [projectKey] }
  }) as unknown as DatasetContext

function planFile(
  change: { deploymentId?: string; candidate?: CandidateRef; liveTrialPercent?: number } = {}
): DeploymentPlanFile {
  const now = Date.now()
  return {
    format: 'quirky.deployment-plan',
    version: 1,
    deploymentId: change.deploymentId ?? 'deployment-1',
    name: 'Candidate rollout',
    author: { kind: 'agent', id: 'proposer' },
    candidate: change.candidate ?? candidateRef,
    prior: priorRef,
    scoring,
    shortlistDigest: null,
    reviewer: {
      actor: owner,
      decisionId: 'review-1',
      decidedAt: now - 1_000,
      expiresAt: now + 86_400_000
    },
    budget: { currency: 'USD', costMicros: 1_000_000, activeMs: 3_600_000 },
    minimumUnits: 10,
    observationWindowMs: 86_400_000,
    liveTrialPercent: change.liveTrialPercent ?? 50,
    criticalConstraints: ['permissions']
  }
}

async function seedVerdicts(records: EvaluationRecords, verdicts: EvaluationVerdict[]) {
  const opened = openExperiment(
    records,
    { nature: 'simulated', enforcesLimits: true },
    { projectKey, operationId: 'seed-run', draft: fixturePlan() },
    1
  )
  if (!opened.ok) {
    throw new Error('experiment_not_opened')
  }
  saveVerdicts(records, projectKey, opened.digest, verdicts, 10)
}

const verdictCand = () => verdictOf(candidateDigest, [0.95, 1_200_000, 300_000], 'verdict-c')
const verdictOther = () => verdictOf(otherDigest, [0.98, 4_500_000, 720_000], 'verdict-o')
const verdictRegress = () =>
  verdictOf(regressDigest, [0.99, 100_000, 60_000], 'verdict-r', {
    outcome: 'rejected',
    permission: 'failed'
  })
const verdictInconclusive = () =>
  verdictOf(inconclusiveDigest, [0.99, 900_000, 200_000], 'verdict-i', {
    outcome: 'inconclusive'
  })

async function publishWith(records: EvaluationRecords, verdicts: EvaluationVerdict[]) {
  const published = publishFrontier(
    records,
    projectKey,
    {
      rules: rulesOf(),
      entries: verdicts.flatMap((verdict) => frontierEntriesFrom(verdict, null)),
      baselineDigest: priorDigest
    },
    20
  )
  if (!published.ok) {
    throw new Error(JSON.stringify(published.reasons))
  }
  return published
}

async function openCommands(holder: { db: EvaluationsDb }) {
  const withProjectDb: WithProjectDb = async (_projectKey, work) => work(holder.db)
  return {
    actFrontier: (input: object) =>
      changeFrontiers(callerOf({ kind: 'desktop' }), { projectKey, ...input }, withProjectDb),
    actDeployment: (input: object) =>
      changeDeployments(callerOf({ kind: 'desktop' }), { projectKey, ...input }, withProjectDb),
    readDeployment: (input: object) =>
      readDeployments(callerOf({ kind: 'desktop' }), { projectKey, ...input }, withProjectDb)
  }
}

async function openInMemory() {
  const datasets = await openDatasetFixture()
  const holder = { db: datasets.db }
  onTestFinished(() => holder.db.close())
  return {
    records: openRecords(holder.db, datasets.vault),
    holder,
    ...(await openCommands(holder))
  }
}

it('runs one approved candidate from naming to rollback and restart replay, refusing rivals', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'deployment-acceptance-'))
  const holder = { db: new EvaluationsDb(directory) }
  onTestFinished(() => {
    holder.db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const datasets = await openDatasetFixture(holder.db)
  const records = openRecords(holder.db, datasets.vault)
  const { actFrontier, actDeployment, readDeployment } = await openCommands(holder)

  const cand = verdictCand()
  const sim = verdictOf(candidateDigest, [0.95, 1_200_000, 300_000], 'verdict-sim', {
    nature: 'simulated'
  })
  const verdicts = [cand, verdictOther(), verdictRegress(), verdictInconclusive(), sim]
  await seedVerdicts(records, verdicts)
  const published = await publishWith(records, verdicts.slice(0, 4))
  const frontierId = published.key.stateId

  // The cheaper regression and the inconclusive candidate cannot be named at all.
  for (const choice of [regressDigest, inconclusiveDigest]) {
    expect(
      await actFrontier({
        action: 'name-candidate',
        frontierId,
        digest: published.digest,
        choice
      })
    ).toMatchObject({ reasons: expect.any(Array) })
  }
  expect(
    await actFrontier({
      action: 'name-candidate',
      frontierId,
      digest: published.digest,
      choice: candidateDigest
    })
  ).toEqual({ ok: true })
  // The competing frontier candidate cannot displace the named one.
  expect(
    await actFrontier({
      action: 'name-candidate',
      frontierId,
      digest: published.digest,
      choice: otherDigest
    })
  ).toMatchObject({
    reasons: expect.arrayContaining([expect.objectContaining({ code: 'intended_already_frozen' })])
  })

  // A competing handoff for the other candidate is refused on the pinned candidate.
  uploads.add(
    `${projectKey}/acc-handoff-other`,
    0,
    JSON.stringify(planFile({ candidate: otherRef }))
  )
  expect(
    await actFrontier({ action: 'handoff', frontierId, uploadId: 'acc-handoff-other' })
  ).toMatchObject({
    reasons: expect.arrayContaining([
      expect.objectContaining({ code: 'handoff_candidate_changed' })
    ])
  })
  uploads.add(`${projectKey}/acc-handoff-1`, 0, JSON.stringify(planFile({ liveTrialPercent: 100 })))
  expect(await actFrontier({ action: 'handoff', frontierId, uploadId: 'acc-handoff-1' })).toEqual({
    ok: true,
    deploymentId: 'deployment-1'
  })
  expect(await readDeployment({ view: 'deployment', deploymentId: 'deployment-1' })).toMatchObject({
    phase: 'shadow',
    isCandidateSelected: false,
    providersDigest: providers,
    assignmentCount: 0
  })
  // Only the genuine launched verdict qualifies: regression, inconclusive and simulated do not.
  for (const [verdictId, code] of [
    ['verdict-r', 'verdict_not_eligible'],
    ['verdict-i', 'verdict_not_eligible'],
    ['verdict-sim', 'evidence_simulated']
  ] as const) {
    expect(
      await actDeployment({ action: 'qualify', deploymentId: 'deployment-1', verdictId })
    ).toMatchObject({
      reasons: expect.arrayContaining([expect.objectContaining({ code })])
    })
  }
  expect(
    await actDeployment({ action: 'qualify', deploymentId: 'deployment-1', verdictId: 'verdict-c' })
  ).toEqual({ ok: true })
  expect(await actDeployment({ action: 'approve-live', deploymentId: 'deployment-1' })).toEqual({
    ok: true
  })
  expect(await readDeployment({ view: 'deployment', deploymentId: 'deployment-1' })).toMatchObject({
    phase: 'trial',
    isCandidateSelected: true
  })

  // Exactly one pinned candidate assignment. A forged digest in the request is ignored: the
  // command seam resolves the observed providers from the stored qualifying verdict, and that
  // resolved digest — never the forged one — is what the assignment records.
  expect(
    await actDeployment({
      action: 'assign',
      deploymentId: 'deployment-1',
      unitId: 'unit-1',
      providersDigest: sha('9')
    })
  ).toEqual({ ok: true, arm: 'candidate' })
  expect(
    loadDeployment(records, deploymentKey(projectKey, 'deployment-1'))?.state.assignments[0]
      .providersDigest
  ).toBe(providers)
  expect(
    await actDeployment({
      action: 'assign',
      deploymentId: 'deployment-1',
      unitId: 'unit-1',
      providersDigest: providers
    })
  ).toEqual({ ok: true, arm: 'candidate' })
  expect(
    await actDeployment({
      action: 'assign',
      deploymentId: 'deployment-1',
      unitId: 'unit-1',
      providersDigest: providers
    })
  ).toEqual({ ok: true, arm: 'candidate' })
  expect(await readDeployment({ view: 'deployment', deploymentId: 'deployment-1' })).toMatchObject({
    assignmentCount: 1
  })

  // Outcomes charge once: a duplicate receipt is free, a conflicting one is refused.
  const outcome1 = {
    action: 'record-outcome',
    deploymentId: 'deployment-1',
    unitId: 'unit-1',
    kind: 'passed',
    costMicros: 100
  }
  expect(await actDeployment(outcome1)).toEqual({ ok: true })
  expect(await actDeployment(outcome1)).toEqual({ ok: true })
  expect(await actDeployment({ ...outcome1, kind: 'failed', costMicros: 999 })).toMatchObject({
    reasons: [expect.objectContaining({ code: 'deployment_outcome_recorded' })]
  })
  expect(await readDeployment({ view: 'deployment', deploymentId: 'deployment-1' })).toMatchObject({
    spentKnownMicros: 100
  })

  // A protected failure stops new assignments and restores the prior selection.
  for (const unitId of ['unit-2', 'unit-3']) {
    expect(
      await actDeployment({
        action: 'assign',
        deploymentId: 'deployment-1',
        unitId,
        providersDigest: providers
      })
    ).toEqual({ ok: true, arm: 'candidate' })
  }
  expect(
    await actDeployment({
      action: 'record-outcome',
      deploymentId: 'deployment-1',
      unitId: 'unit-2',
      kind: 'critical',
      costMicros: 50
    })
  ).toEqual({ ok: true })
  expect(await readDeployment({ view: 'deployment', deploymentId: 'deployment-1' })).toMatchObject({
    phase: 'stopped',
    isCandidateSelected: false,
    stopReason: { code: 'deployment_critical_regression' }
  })
  expect(
    await actDeployment({
      action: 'assign',
      deploymentId: 'deployment-1',
      unitId: 'unit-4',
      providersDigest: providers
    })
  ).toMatchObject({ reasons: [expect.objectContaining({ code: 'deployment_stopped' })] })

  // Rollback restores the prior selection once; a late outcome stays on record, charged once.
  expect(await actDeployment({ action: 'rollback', deploymentId: 'deployment-1' })).toEqual({
    ok: true
  })
  expect(await actDeployment({ action: 'rollback', deploymentId: 'deployment-1' })).toEqual({
    ok: true
  })
  const late = {
    action: 'record-outcome',
    deploymentId: 'deployment-1',
    unitId: 'unit-3',
    kind: 'passed',
    costMicros: 25
  }
  expect(await actDeployment(late)).toEqual({ ok: true })
  expect(await actDeployment(late)).toEqual({ ok: true })
  const afterRollback = await readDeployment({
    view: 'deployment',
    deploymentId: 'deployment-1'
  })
  expect(afterRollback).toMatchObject({ phase: 'rolled-back', spentKnownMicros: 175 })
  // SAFETY: readDeployments returns the detail shape above; this only retypes that known shape.
  const detail = afterRollback as {
    events: { type: string }[]
    assignments: { unitId: string; arm: string; outcome: object }[]
  }
  expect(detail.events.filter(({ type }) => type === 'rolled-back')).toHaveLength(1)
  const { assignments } = detail
  expect(assignments.map(({ arm }) => arm)).toEqual(['candidate', 'candidate', 'candidate'])
  expect(assignments.find(({ unitId }) => unitId === 'unit-3')?.outcome).toMatchObject({
    kind: 'passed',
    costMicros: 25,
    afterRollback: true
  })

  // Restart: the rolled-back state, pinned arms and single charge survive reopening the store.
  holder.db.close()
  holder.db = new EvaluationsDb(directory)
  expect(await readDeployment({ view: 'deployment', deploymentId: 'deployment-1' })).toMatchObject({
    phase: 'rolled-back',
    spentKnownMicros: 175,
    assignmentCount: 3
  })
  expect(
    await actDeployment({
      action: 'assign',
      deploymentId: 'deployment-1',
      unitId: 'unit-3',
      providersDigest: providers
    })
  ).toEqual({ ok: true, arm: 'candidate' })
  expect(
    await actDeployment({
      action: 'assign',
      deploymentId: 'deployment-1',
      unitId: 'unit-9',
      providersDigest: providers
    })
  ).toMatchObject({ reasons: [expect.objectContaining({ code: 'deployment_stopped' })] })
  expect(await actDeployment(late)).toEqual({ ok: true })
  expect(await readDeployment({ view: 'deployment', deploymentId: 'deployment-1' })).toMatchObject({
    spentKnownMicros: 175,
    assignmentCount: 3
  })
})
it('refuses a competing rollout while one is active; shadow needs no observation', async () => {
  const { records, actFrontier, actDeployment, readDeployment } = await openInMemory()
  await seedVerdicts(records, [verdictCand(), verdictOther()])
  const published = await publishWith(records, [verdictCand(), verdictOther()])
  const frontierId = published.key.stateId
  expect(
    await actFrontier({
      action: 'name-candidate',
      frontierId,
      digest: published.digest,
      choice: candidateDigest
    })
  ).toEqual({ ok: true })
  uploads.add(
    `${projectKey}/acc-handoff-drift`,
    0,
    JSON.stringify(planFile({ deploymentId: 'deployment-drift' }))
  )
  expect(
    await actFrontier({ action: 'handoff', frontierId, uploadId: 'acc-handoff-drift' })
  ).toEqual({ ok: true, deploymentId: 'deployment-drift' })
  // Shadow is non-acting: a forged panel digest is ignored and no observation is required.
  expect(
    await actDeployment({
      action: 'assign',
      deploymentId: 'deployment-drift',
      unitId: 'unit-a',
      providersDigest: sha('9')
    })
  ).toEqual({ ok: true, arm: 'shadow' })
  // The same scoped cohort already has an active authority: a competing rollout is refused.
  uploads.add(
    `${projectKey}/acc-competing`,
    0,
    JSON.stringify(planFile({ deploymentId: 'deployment-2' }))
  )
  expect(await actDeployment({ action: 'add', uploadId: 'acc-competing' })).toMatchObject({
    reasons: [expect.objectContaining({ code: 'deployment_competing' })]
  })
  expect(
    await readDeployment({ view: 'deployment', deploymentId: 'deployment-drift' })
  ).toMatchObject({ phase: 'shadow', assignmentCount: 1 })
  // Once the first authority stops, the competing plan may open as the single authority.
  expect(await actDeployment({ action: 'stop', deploymentId: 'deployment-drift' })).toEqual({
    ok: true
  })
  uploads.add(
    `${projectKey}/acc-competing-2`,
    0,
    JSON.stringify(planFile({ deploymentId: 'deployment-2' }))
  )
  expect(await actDeployment({ action: 'add', uploadId: 'acc-competing-2' })).toEqual({
    ok: true,
    deploymentId: 'deployment-2'
  })
})

it('refuses qualification under providers other than the pinned ones', async () => {
  const { records, actDeployment, readDeployment } = await openInMemory()
  await seedVerdicts(records, [verdictCand()])
  uploads.add(
    `${projectKey}/acc-direct`,
    0,
    JSON.stringify(planFile({ deploymentId: 'deployment-direct' }))
  )
  expect(await actDeployment({ action: 'add', uploadId: 'acc-direct' })).toEqual({
    ok: true,
    deploymentId: 'deployment-direct'
  })
  // The pin is seeded through the store-level execution seam, the only path that records one.
  expect(
    assignUnit(
      records,
      deploymentKey(projectKey, 'deployment-direct'),
      'unit-p',
      owner,
      Date.now(),
      sha('9')
    )
  ).toMatchObject({ ok: true, assignment: { arm: 'shadow' } })
  expect(
    await actDeployment({
      action: 'qualify',
      deploymentId: 'deployment-direct',
      verdictId: 'verdict-c'
    })
  ).toMatchObject({
    reasons: [expect.objectContaining({ code: 'deployment_provider_drift' })]
  })
  expect(
    await readDeployment({ view: 'deployment', deploymentId: 'deployment-direct' })
  ).toMatchObject({ qualified: null, phase: 'shadow' })
  expect(
    await actDeployment({
      action: 'assign',
      deploymentId: 'deployment-direct',
      unitId: 'unit-q',
      providersDigest: sha('9')
    })
  ).toEqual({ ok: true, arm: 'shadow' })
})
