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
import { readDeployments } from '../deployments/deployment-commands'
import type { DeploymentPlanFile } from '../deployments/deployment-plan'
import { fixturePlan } from '../experiments/experiment-fixtures'
import { openExperiment, saveVerdicts } from '../experiments/experiment-runner'
import { openRecords } from '../records/sealed-records'
import { changeFrontiers, readFrontiers } from './frontier-commands'
import { frontierEntriesFrom, type FrontierRules } from './frontier-records'
import { publishFrontier } from './frontier-store'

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
const scoring = rev('scoring', 'e')

const rulesOf = (origin: 'launched' | 'recorded'): FrontierRules => ({
  version: 1,
  id: 'frontier-1',
  basis: {
    cohort: { projectKey, taskClass: 'bug-fix', risk: 'high' },
    dataset: rev('dataset', '2'),
    partition: 'validation',
    scoring,
    environment: sha('4'),
    providers: sha('5'),
    resourceLimits: sha('6')
  },
  nature: 'measured',
  origin,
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

function verdictOf(
  digest: string,
  [recall, cost, time]: [number, number, number],
  id: string,
  rules: FrontierRules,
  change: Partial<EvaluationVerdict> = {}
): EvaluationVerdict {
  return {
    version: 1,
    id,
    experimentId: 'experiment-1',
    planDigest: sha('9'),
    shortlistDigest: null,
    basis: rules.basis,
    nature: 'measured',
    origin: rules.origin,
    outcome: 'eligible',
    candidate: {
      configurationDigest: digest,
      constraints: [{ id: 'permissions', status: 'passed', reason: null }],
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
    decidedAt: 10,
    ...change
  }
}

type Caller = Pick<NonNullable<DatasetContext['invocation']>, 'kind' | 'source'>
const callerOf = (caller: Caller) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands use only the caller and the secret store, and public cases need no secrets.
  ({
    invocation: { ...caller, subject: 'owner', projectKeys: [projectKey] }
  }) as unknown as DatasetContext

async function open() {
  const datasets = await openDatasetFixture()
  const { db, vault } = datasets
  onTestFinished(() => db.close())
  const records = openRecords(db, vault)
  const withProjectDb: WithProjectDb = async (_projectKey, work) => work(db)
  return {
    records,
    read: (input: object, caller: Caller = { kind: 'desktop' }) =>
      readFrontiers(callerOf(caller), { projectKey, ...input }, withProjectDb),
    act: (input: object, caller: Caller = { kind: 'desktop' }) =>
      changeFrontiers(callerOf(caller), { projectKey, ...input }, withProjectDb),
    readDeployments: (input: object) =>
      readDeployments(callerOf({ kind: 'desktop' }), { projectKey, ...input }, withProjectDb)
  }
}

function planFile(): DeploymentPlanFile {
  const now = Date.now()
  return {
    format: 'quirky.deployment-plan',
    version: 1,
    deploymentId: 'deployment-1',
    name: 'Candidate rollout',
    author: { kind: 'agent', id: 'proposer' },
    candidate: candidateRef,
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
    liveTrialPercent: 50,
    criticalConstraints: ['permissions']
  }
}

async function seedVerdicts(
  records: ReturnType<typeof openRecords>,
  verdicts: EvaluationVerdict[]
): Promise<void> {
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

async function scenario(
  origin: 'launched' | 'recorded',
  nature: 'measured' | 'simulated' = 'measured'
) {
  const rules = rulesOf(origin)
  const verdictC = verdictOf(candidateDigest, [0.95, 1_200_000, 300_000], 'verdict-c', rules, {
    nature
  })
  const verdictO = verdictOf(otherDigest, [0.98, 4_500_000, 720_000], 'verdict-o', rules, {
    nature
  })
  return { rules, verdicts: [verdictC, verdictO] }
}

it('hands a named frontier candidate to a frozen deployment through the commands', async () => {
  const { act, read, readDeployments: readDeps, records } = await open()
  const { rules, verdicts } = await scenario('launched')
  await seedVerdicts(records, verdicts)
  const entries = verdicts.flatMap((verdict) => frontierEntriesFrom(verdict, null))
  const published = publishFrontier(
    records,
    projectKey,
    { rules, entries, baselineDigest: priorDigest },
    20
  )
  if (!published.ok) {
    throw new Error(JSON.stringify(published.reasons))
  }
  const frontierId = published.key.stateId
  expect(
    await act({
      action: 'name-candidate',
      frontierId,
      digest: published.digest,
      choice: candidateDigest
    })
  ).toEqual({ ok: true })
  uploads.add(`${projectKey}/handoff-1`, 0, JSON.stringify(planFile()))
  expect(await act({ action: 'handoff', frontierId, uploadId: 'handoff-1' })).toEqual({
    ok: true,
    deploymentId: 'deployment-1'
  })
  expect(await readDeps({ view: 'deployment', deploymentId: 'deployment-1' })).toMatchObject({
    phase: 'shadow',
    candidateDigest,
    priorDigest,
    isCandidateSelected: false
  })
  expect(await read({ view: 'frontier', frontierId })).toMatchObject({
    candidate: { namedBy: 'owner' }
  })
})

it('refuses the handoff for recorded evidence and for a simulated verdict', async () => {
  const recorded = await open()
  const rec = await scenario('recorded')
  await seedVerdicts(recorded.records, rec.verdicts)
  const recPublished = publishFrontier(
    recorded.records,
    projectKey,
    {
      rules: rec.rules,
      entries: rec.verdicts.flatMap((verdict) => frontierEntriesFrom(verdict, null)),
      baselineDigest: priorDigest
    },
    20
  )
  if (!recPublished.ok) {
    throw new Error(JSON.stringify(recPublished.reasons))
  }
  await recorded.act({
    action: 'name-candidate',
    frontierId: recPublished.key.stateId,
    digest: recPublished.digest,
    choice: candidateDigest
  })
  uploads.add(`${projectKey}/handoff-rec`, 0, JSON.stringify(planFile()))
  expect(
    await recorded.act({
      action: 'handoff',
      frontierId: recPublished.key.stateId,
      uploadId: 'handoff-rec'
    })
  ).toMatchObject({ reasons: [{ code: 'evidence_recorded' }] })

  const simulated = await open()
  const sim = await scenario('launched')
  await seedVerdicts(simulated.records, [
    verdictOf(candidateDigest, [0.95, 1_200_000, 300_000], 'verdict-c', sim.rules, {
      nature: 'simulated'
    })
  ])
  const simPublished = publishFrontier(
    simulated.records,
    projectKey,
    {
      rules: sim.rules,
      entries: sim.verdicts.flatMap((verdict) => frontierEntriesFrom(verdict, null)),
      baselineDigest: priorDigest
    },
    20
  )
  if (!simPublished.ok) {
    throw new Error(JSON.stringify(simPublished.reasons))
  }
  await simulated.act({
    action: 'name-candidate',
    frontierId: simPublished.key.stateId,
    digest: simPublished.digest,
    choice: candidateDigest
  })
  uploads.add(`${projectKey}/handoff-sim`, 0, JSON.stringify(planFile()))
  expect(
    await simulated.act({
      action: 'handoff',
      frontierId: simPublished.key.stateId,
      uploadId: 'handoff-sim'
    })
  ).toMatchObject({ reasons: [{ code: 'evidence_simulated' }] })
})

it('refuses a handoff whose reviewer is not the person handing it over', async () => {
  const { act, records } = await open()
  const { rules, verdicts } = await scenario('launched')
  await seedVerdicts(records, verdicts)
  const published = publishFrontier(
    records,
    projectKey,
    {
      rules,
      entries: verdicts.flatMap((verdict) => frontierEntriesFrom(verdict, null)),
      baselineDigest: priorDigest
    },
    20
  )
  if (!published.ok) {
    throw new Error(JSON.stringify(published.reasons))
  }
  await act({
    action: 'name-candidate',
    frontierId: published.key.stateId,
    digest: published.digest,
    choice: candidateDigest
  })
  const forged = planFile()
  forged.reviewer = { ...forged.reviewer, actor: { kind: 'user', id: 'somebody-else' } }
  uploads.add(`${projectKey}/handoff-forged`, 0, JSON.stringify(forged))
  expect(
    await act({
      action: 'handoff',
      frontierId: published.key.stateId,
      uploadId: 'handoff-forged'
    })
  ).toMatchObject({ reasons: [{ code: 'deployment_reviewer_not_caller' }] })
})
