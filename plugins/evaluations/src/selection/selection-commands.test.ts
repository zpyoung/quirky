import { expect, it, onTestFinished } from 'vitest'
import { openDatasetFixture } from '../contracts/dataset-fixture'
import { uploads, type DatasetContext, type WithProjectDb } from '../dataset/dataset-commands'
import { configurationDigest, type Actor, type CandidateRef } from '../evidence/evidence-records'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { fixtureDigest, fixturePlan } from '../experiments/experiment-fixtures'
import { freezeExperimentPlan } from '../experiments/experiment-plan'
import { openExperiment, saveVerdicts } from '../experiments/experiment-runner'
import { openRecords } from '../records/sealed-records'
import { frontierEntriesFrom } from '../search/frontier-records'
import { frontierRulesFrom } from '../search/frontier-publishing'
import { invalidateFrontiers, publishFrontier } from '../search/frontier-store'
import { changeSelection, readSelection } from './selection-commands'
import type { SelectionRuleFile } from './selection-rule'

const projectKey = 'project:shop'
const owner: Actor = { kind: 'user', id: 'owner' }
// One consistent context everywhere: the frozen plan pins resourceLimits from its own
// limits, and verdicts below reuse that exact basis instead of a fabricated digest.
const cohort = { projectKey, taskClass: 'bug-fix', risk: 'low' }
const draftPlan = fixturePlan()
const frozenSelection = freezeExperimentPlan({
  ...draftPlan,
  basis: { ...draftPlan.basis, cohort },
  cases: draftPlan.cases.map((planned) => ({ ...planned, cohort }))
})
if (!frozenSelection.ok) {
  throw new Error(frozenSelection.reasons.map(({ code }) => code).join(' '))
}
const plan = frozenSelection.frozen.plan
const resourceLimits = plan.basis.resourceLimits
const baselineCandidate = plan.baseline.candidate
const priorDigest = configurationDigest(baselineCandidate.configuration)
const candidate = { ...plan.candidates[0].candidate, parentDigest: priorDigest }
const candidateDigest = configurationDigest(candidate.configuration)
const otherCandidate: CandidateRef = {
  id: 'other-1',
  configuration: {
    definition: { id: 'other-def', revision: 1, digest: fixtureDigest('other-def') },
    contextPolicy: null
  },
  parentDigest: candidateDigest,
  capabilities: []
}
const scoring = { id: 'scoring', revision: 1, digest: fixtureDigest('scoring') }
const providers = fixtureDigest('providers')

const ruleFile = (change: Partial<SelectionRuleFile> = {}): SelectionRuleFile => ({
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
  },
  ...change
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
      resourceLimits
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
          uncertainty: { low: 100_000, high: 100_000 },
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
const recommend = (change: object = {}) => ({
  action: 'recommend',
  task,
  explicitChoiceDigest: null,
  ...change
})

it('refuses a rule file that is not JSON, through the real upload store', async () => {
  const { act } = await open()
  uploads.add(`${projectKey}/rule-bad`, 0, '{"format":')
  await expect(act({ action: 'add', uploadId: 'rule-bad' })).resolves.toMatchObject({
    problem: 'invalid_selection_rule',
    detail: 'JSON'
  })
})

it('stays off until the owner enables it, then recommends only from measured launched evidence', async () => {
  const { act, read, records } = await open()
  uploads.add(`${projectKey}/rule-1`, 0, JSON.stringify(ruleFile()))
  expect(await act({ action: 'add', uploadId: 'rule-1' })).toEqual({ ok: true, ruleId: 'rule-1' })
  await seedVerdicts(records, [
    verdictOf({ id: 'verdict-simulated', nature: 'simulated' }),
    verdictOf({ id: 'verdict-measured' })
  ])
  expect(await read({ view: 'list' })).toMatchObject({ isEnabled: false })
  expect(await act(recommend())).toMatchObject({
    ok: true,
    recommendation: { kind: 'default', configurationDigest: priorDigest }
  })
  expect(await act({ action: 'set-enabled', isEnabled: true })).toMatchObject({
    ok: true,
    isEnabled: true
  })
  expect(await act(recommend())).toMatchObject({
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
    rules: [{ ruleId: 'rule-1', targetCount: 1 }]
  })
  expect(await act({ action: 'set-enabled', isEnabled: false })).toMatchObject({
    ok: true,
    isEnabled: false
  })
  expect(await act(recommend())).toMatchObject({
    ok: true,
    recommendation: { kind: 'default', configurationDigest: priorDigest }
  })
  expect(await read({ view: 'list' }, { kind: 'paired-device' })).toMatchObject({
    counts: { rules: 1 }
  })
})

it('refuses a forged approver and a changed rule, and never recommends from scripted evidence', async () => {
  const { act, records } = await open()
  uploads.add(
    `${projectKey}/forged-1`,
    0,
    JSON.stringify(
      ruleFile({
        approver: {
          actor: { kind: 'user', id: 'mallory' },
          decisionId: 'review-1',
          decidedAt: 100,
          expiresAt: 4_102_444_800_000
        }
      })
    )
  )
  expect(await act({ action: 'add', uploadId: 'forged-1' })).toMatchObject({
    reasons: [{ code: 'selection_approver_not_caller', subject: 'review-1' }]
  })
  uploads.add(`${projectKey}/rule-1`, 0, JSON.stringify(ruleFile()))
  await act({ action: 'add', uploadId: 'rule-1' })
  uploads.add(`${projectKey}/rule-2`, 0, JSON.stringify({ ...ruleFile(), name: 'Changed' }))
  expect(await act({ action: 'add', uploadId: 'rule-2' })).toMatchObject({
    reasons: [{ code: 'selection_rule_changed', subject: 'rule-1' }]
  })
  await seedVerdicts(records, [verdictOf({ nature: 'simulated' })])
  await act({ action: 'set-enabled', isEnabled: true })
  expect(await act(recommend())).toMatchObject({
    ok: true,
    recommendation: {
      kind: 'default',
      configurationDigest: priorDigest,
      reasons: [{ code: 'evidence_simulated' }]
    }
  })
})

it('derives the default from the matching rule or the stored default, never from rule order', async () => {
  const { act, records } = await open()
  const otherRule = ruleFile({
    ruleId: 'rule-0',
    name: 'High-risk work',
    cohort: { projectKey, taskClass: 'bug-fix', risk: 'high' },
    default: { candidate, scoring, model: 'model-other' },
    targets: [{ candidate: otherCandidate, scoring, model: 'model-other-target' }]
  })
  uploads.add(`${projectKey}/rule-0`, 0, JSON.stringify(otherRule))
  expect(await act({ action: 'add', uploadId: 'rule-0' })).toMatchObject({ ok: true })
  uploads.add(`${projectKey}/rule-1`, 0, JSON.stringify(ruleFile()))
  expect(await act({ action: 'add', uploadId: 'rule-1' })).toMatchObject({ ok: true })
  await seedVerdicts(records, [verdictOf()])
  await act({ action: 'set-enabled', isEnabled: true })
  // No rule matches medium risk and no default is stored: missing data approves nothing.
  expect(await act(recommend({ task: { ...task, risk: 'medium' } }))).toMatchObject({
    reasons: [{ code: 'selection_no_default' }]
  })
  // The low-risk task matches rule-1 only: its default is the rollback, not rule-0's.
  expect(await act(recommend())).toMatchObject({
    ok: true,
    recommendation: {
      kind: 'target',
      configurationDigest: candidateDigest,
      rollbackDigest: priorDigest
    }
  })
  // An explicit choice outside the approved targets is refused, never taken on trust.
  expect(await act(recommend({ explicitChoiceDigest: 'f'.repeat(64) }))).toMatchObject({
    reasons: [{ code: 'selection_candidate_unapproved' }]
  })
})

it('refuses mixed provider evidence outright, and pauses when the default is withdrawn', async () => {
  const { act, records } = await open()
  uploads.add(`${projectKey}/rule-1`, 0, JSON.stringify(ruleFile()))
  await act({ action: 'add', uploadId: 'rule-1' })
  const base = verdictOf()
  await seedVerdicts(records, [
    verdictOf({ id: 'verdict-a' }),
    verdictOf({
      id: 'verdict-b',
      basis: { ...base.basis, providers: fixtureDigest('providers-b') }
    })
  ])
  await act({ action: 'set-enabled', isEnabled: true })
  expect(await act(recommend())).toMatchObject({
    reasons: [{ code: 'selection_providers_mixed' }]
  })

  const withdrawn = await open()
  uploads.add(`${projectKey}/rule-1`, 0, JSON.stringify(ruleFile()))
  await withdrawn.act({ action: 'add', uploadId: 'rule-1' })
  const simulated = verdictOf({ nature: 'simulated' })
  await seedVerdicts(withdrawn.records, [simulated])
  const published = publishFrontier(
    withdrawn.records,
    projectKey,
    {
      rules: frontierRulesFrom(plan, 0),
      entries: frontierEntriesFrom(simulated, null),
      baselineDigest: priorDigest
    },
    20
  )
  if (!published.ok) {
    throw new Error(JSON.stringify(published.reasons))
  }
  invalidateFrontiers(withdrawn.records, projectKey, {
    kind: 'candidate-withdrawn',
    subject: priorDigest,
    at: 30,
    by: owner,
    note: 'Withdrawn in test'
  })
  await withdrawn.act({ action: 'set-enabled', isEnabled: true })
  expect(await withdrawn.act(recommend())).toMatchObject({
    ok: true,
    recommendation: { kind: 'paused', configurationDigest: null }
  })
})

it.each([
  ['provider-drift', providers],
  ['dataset-withdrawn', fixtureDigest('dataset')],
  ['candidate-withdrawn', candidateDigest]
] as const)(
  'recommends no result after a %s that no stored frontier shows',
  async (kind, subject) => {
    const { act, records } = await open()
    uploads.add(`${projectKey}/rule-1`, 0, JSON.stringify(ruleFile()))
    await act({ action: 'add', uploadId: 'rule-1' })
    await seedVerdicts(records, [verdictOf()])
    await act({ action: 'set-enabled', isEnabled: true })
    expect(await act(recommend())).toMatchObject({ recommendation: { kind: 'target' } })
    invalidateFrontiers(records, projectKey, { kind, subject, at: 30 })
    expect(await act(recommend())).toMatchObject({
      recommendation: {
        kind: 'default',
        configurationDigest: priorDigest,
        reasons: expect.arrayContaining([expect.objectContaining({ code: 'withdrawn' })])
      }
    })
  }
)

it('fails closed when a stored frontier is damaged instead of treating it as no withdrawals', async () => {
  const { act, records } = await open()
  uploads.add(`${projectKey}/rule-1`, 0, JSON.stringify(ruleFile()))
  await act({ action: 'add', uploadId: 'rule-1' })
  const verdict = verdictOf()
  await seedVerdicts(records, [verdict])
  const published = publishFrontier(
    records,
    projectKey,
    {
      rules: frontierRulesFrom(plan, 0),
      entries: frontierEntriesFrom(verdict, null),
      baselineDigest: priorDigest
    },
    20
  )
  if (!published.ok) {
    throw new Error(JSON.stringify(published.reasons))
  }
  const key = published.key
  const stored = records.state(key)
  if (stored === null) {
    throw new Error('frontier_missing')
  }
  records.saveState(key, stored.revision, { state: { bogus: true }, isOpen: true, at: 30 })
  await act({ action: 'set-enabled', isEnabled: true })
  expect(await act(recommend())).toMatchObject({ problem: 'frontier_changed_in_store' })
})

it('fails closed when a stored rule is damaged, and refuses an expired matched default', async () => {
  const damaged = await open()
  uploads.add(`${projectKey}/rule-1`, 0, JSON.stringify(ruleFile()))
  await damaged.act({ action: 'add', uploadId: 'rule-1' })
  const ruleKey = {
    projectKey,
    kind: 'selection-rule',
    stateId: 'rule-1'
  }
  const storedRule = damaged.records.state(ruleKey)
  if (storedRule === null) {
    throw new Error('rule_missing')
  }
  damaged.records.saveState(ruleKey, storedRule.revision, {
    state: { bogus: true },
    isOpen: true,
    at: 30
  })
  expect(await damaged.read({ view: 'list' })).toMatchObject({
    problem: 'selection_records_damaged'
  })

  const expired = await open()
  uploads.add(
    `${projectKey}/rule-expired`,
    0,
    JSON.stringify(
      ruleFile({
        approver: {
          actor: owner,
          decisionId: 'review-1',
          decidedAt: 100,
          expiresAt: 2_000
        }
      })
    )
  )
  expect(await expired.act({ action: 'add', uploadId: 'rule-expired' })).toMatchObject({
    ok: true,
    ruleId: 'rule-1'
  })
  await expired.act({ action: 'set-enabled', isEnabled: true })
  expect(await expired.act(recommend())).toMatchObject({
    reasons: [{ code: 'selection_no_default' }]
  })
})
