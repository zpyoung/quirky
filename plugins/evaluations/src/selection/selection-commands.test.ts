import { expect, it, onTestFinished } from 'vitest'
import { openDatasetFixture } from '../contracts/dataset-fixture'
import { uploads, type DatasetContext, type WithProjectDb } from '../dataset/dataset-commands'
import { configurationDigest, type Actor } from '../evidence/evidence-records'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { fixtureDigest, fixturePlan } from '../experiments/experiment-fixtures'
import { openExperiment, saveVerdicts } from '../experiments/experiment-runner'
import { openRecords } from '../records/sealed-records'
import { changeSelection, readSelection } from './selection-commands'
import type { SelectionRuleFile } from './selection-rule'

const projectKey = 'project:shop'
const owner: Actor = { kind: 'user', id: 'owner' }
const plan = fixturePlan()
const baselineCandidate = plan.baseline.candidate
const priorDigest = configurationDigest(baselineCandidate.configuration)
const candidate = { ...plan.candidates[0].candidate, parentDigest: priorDigest }
const candidateDigest = configurationDigest(candidate.configuration)
const scoring = { id: 'scoring', revision: 1, digest: fixtureDigest('scoring') }
const providers = fixtureDigest('providers')

const ruleFile = (): SelectionRuleFile => ({
  format: 'quirky.selection-rule',
  version: 1,
  ruleId: 'rule-1',
  name: 'Ordinary bug fixes',
  author: { kind: 'agent', id: 'proposer' },
  cohort: { projectKey, taskClass: 'bug-fix', risk: 'low' },
  requiredSignals: [],
  default: { candidate: baselineCandidate, scoring, model: 'model-default' },
  targets: [{ candidate, scoring, model: 'model-candidate' }],
  eligibility: {
    minimumUnits: 1,
    followUpMs: 1,
    expiresAt: 4_102_444_800_000,
    requiredConstraints: [],
    floors: []
  },
  preference: 'lowest-cost',
  qualityMetricId: null,
  approver: {
    actor: owner,
    decisionId: 'review-1',
    decidedAt: 100,
    expiresAt: 4_102_444_800_000
  }
})

function verdictOf(change: Partial<EvaluationVerdict> = {}): EvaluationVerdict {
  return {
    version: 1,
    id: 'verdict-1',
    experimentId: 'experiment-1',
    planDigest: fixtureDigest('plan'),
    shortlistDigest: null,
    basis: {
      cohort: { projectKey, taskClass: 'bug-fix', risk: 'low' },
      dataset: { id: 'dataset', revision: 1, digest: fixtureDigest('dataset') },
      partition: 'validation',
      scoring,
      environment: fixtureDigest('environment'),
      providers,
      resourceLimits: null
    },
    nature: 'measured',
    origin: 'launched',
    outcome: 'eligible',
    candidate: {
      configurationDigest: candidateDigest,
      constraints: [],
      measurements: {
        cost: {
          value: 100_000,
          unit: 'usd-micros',
          uncertainty: null,
          samples: 20,
          reason: null,
          evidence: []
        }
      }
    },
    baseline: { configurationDigest: priorDigest, constraints: [], measurements: {} },
    effects: {},
    coverage: { units: 20, plannedPairs: 20, completePairs: 20, omittedPairs: 0 },
    reasons: [],
    evidenceIds: ['evidence-1'],
    evaluator: { kind: 'plugin', id: 'evaluator' },
    startedAt: 50,
    decidedAt: 60,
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
      readSelection(callerOf(caller), { projectKey, ...input }, withProjectDb),
    act: (input: object, caller: Caller = { kind: 'desktop' }) =>
      changeSelection(callerOf(caller), { projectKey, ...input }, withProjectDb)
  }
}

async function seedVerdicts(
  records: ReturnType<typeof openRecords>,
  verdicts: EvaluationVerdict[]
): Promise<void> {
  const opened = openExperiment(
    records,
    { nature: 'simulated', enforcesLimits: true },
    { projectKey, operationId: 'seed-run', draft: plan },
    1
  )
  if (!opened.ok) {
    throw new Error('experiment_not_opened')
  }
  saveVerdicts(records, projectKey, opened.digest, verdicts, 10)
}

const task = { projectKey, taskClass: 'bug-fix', risk: 'low', signals: {} }

it('adds a frozen rule, recommends only from measured launched evidence, and honours disable', async () => {
  const { act, read, records } = await open()
  uploads.add(`${projectKey}/rule-1`, 0, JSON.stringify(ruleFile()))
  expect(await act({ action: 'add', uploadId: 'rule-1' })).toEqual({ ok: true, ruleId: 'rule-1' })
  await seedVerdicts(records, [
    verdictOf({ id: 'verdict-simulated', nature: 'simulated' }),
    verdictOf({ id: 'verdict-measured' })
  ])
  const recommended = await act({
    action: 'recommend',
    task,
    providersDigest: providers,
    explicitChoiceDigest: null,
    withdrawnDigests: []
  })
  expect(recommended).toMatchObject({
    ok: true,
    recommendation: {
      kind: 'target',
      isRecommendationOnly: true,
      configurationDigest: candidateDigest,
      rollbackDigest: priorDigest,
      eligibleVerdicts: 1
    }
  })
  expect(await read({ view: 'list' })).toMatchObject({
    isEnabled: true,
    rules: [{ ruleId: 'rule-1', targetCount: 1 }],
    recommendations: [{ kind: 'target', configurationDigest: candidateDigest }]
  })
  expect(await act({ action: 'set-enabled', isEnabled: false })).toMatchObject({
    ok: true,
    isEnabled: false
  })
  const disabled = await act({
    action: 'recommend',
    task,
    providersDigest: providers,
    explicitChoiceDigest: null,
    withdrawnDigests: []
  })
  expect(disabled).toMatchObject({
    ok: true,
    recommendation: { kind: 'default', configurationDigest: priorDigest }
  })
  expect(await read({ view: 'list' }, { kind: 'paired-device' })).toMatchObject({
    counts: { rules: 1 }
  })
})

it('never recommends from scripted evidence alone, and refuses a changed rule', async () => {
  const { act, records } = await open()
  uploads.add(`${projectKey}/rule-1`, 0, JSON.stringify(ruleFile()))
  await act({ action: 'add', uploadId: 'rule-1' })
  uploads.add(`${projectKey}/rule-2`, 0, JSON.stringify({ ...ruleFile(), name: 'Changed' }))
  expect(await act({ action: 'add', uploadId: 'rule-2' })).toMatchObject({
    reasons: [{ code: 'selection_rule_changed', subject: 'rule-1' }]
  })
  await seedVerdicts(records, [verdictOf({ nature: 'simulated' })])
  const recommended = await act({
    action: 'recommend',
    task,
    providersDigest: providers,
    explicitChoiceDigest: null,
    withdrawnDigests: []
  })
  expect(recommended).toMatchObject({
    ok: true,
    recommendation: { kind: 'default', configurationDigest: priorDigest }
  })
  expect(recommended).toMatchObject({
    recommendation: { reasons: [{ code: 'evidence_simulated' }] }
  })
})
