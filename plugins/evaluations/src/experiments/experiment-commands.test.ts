import { tmpdir } from 'node:os'
import type { Context } from '@quirky/plugin-sdk'
import { expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import type { WithProjectDb } from '../dataset/dataset-commands'
import { ATTEMPT_FOLDER } from './attempt-folder-record'
import { OUTCOME_RULE, usd } from '../contracts/delivery-outcome-fixture'
import { fixtureRun } from '../contracts/run-history-fixture'
import { observationId, OutcomeLedger } from '../outcomes/outcome-ledger'
import { RunObservations } from '../store/run-observations'
import { attemptPlan, closeFolder, openFolders } from './attempt-folders'
import { loadRecorded, saveRecorded } from './attempt-recording'
import { configurationDigest, type Measurement } from '../evidence/evidence-records'
import { shortlistFreezeDigest } from '../evidence/search-objective'
import { draftPlan } from './experiment-approval'
import { armConfiguration } from './recorded-plan'
import { person } from './recorded-experiment.fixture'
import { searchStateSchema } from '../search/search-state'
import {
  applyBudget,
  draftOperationId,
  finishOperation,
  openSearchBudget,
  reserveDraft
} from '../search/search-budget'
import { objectiveWith } from '../search/search-scenario.fixture'
import type { SearchPolicy } from '../search/search-policy'
import { buildTrialSchedule } from './trial-schedule'
import { decideExperiment } from './experiment-verdict'
import { runFixture, scored } from './experiment-fixtures'
import { openExperiment, saveVerdicts } from './experiment-runner'
import { changeExperiments, readExperiments } from './experiment-commands'
import { openRecordedFixture } from './recorded-experiment.fixture'

const list = z.object({
  experiments: z.array(z.object({ experimentId: z.string(), folders: z.number() }))
})

async function open(families?: string[]) {
  const fixture = await openRecordedFixture(families)
  const { store, db, secrets } = fixture
  const { projectKey } = store
  onTestFinished(async () => {
    for (const { workspaceId } of openFolders(store)) {
      await closeFolder(store, workspaceId)
    }
    db.close()
  })
  const withProjectDb: WithProjectDb = async (_projectKey, work) => work(db)
  const context =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands use only the caller, the secret store and the profile folder.
    {
      invocation: { kind: 'desktop', subject: 'owner', projectKeys: [projectKey] },
      secrets,
      profile: { directory: async () => ({ path: tmpdir(), generation: 'current' }) }
    } as unknown as Context
  return {
    ...fixture,
    read: (input: object) => readExperiments(context, { projectKey, ...input }, withProjectDb),
    act: (input: object) => changeExperiments(context, { projectKey, ...input }, withProjectDb)
  }
}

it('removes a plan only while nobody approved it, also from a window that still offers that', async () => {
  const { act, add, approve, read } = await open()
  const [removed, experimentId] = [add(), add()]
  expect(await act({ action: 'remove', experimentId: removed })).toEqual({ experimentId: null })
  expect(await read({ view: 'experiment', experimentId: removed })).toMatchObject({
    problem: 'experiment_not_found'
  })

  approve(experimentId)
  expect(await act({ action: 'remove', experimentId })).toMatchObject({ problem: 'plan_changed' })
  expect(await read({ view: 'experiment', experimentId })).toMatchObject({
    experiment: { state: 'attempts' }
  })
  expect(await act({ action: 'cancel', experimentId })).toEqual({ experimentId })
  expect(await read({ view: 'experiment', experimentId })).toMatchObject({
    experiment: { state: 'cancelled' }
  })
})

it('offers no folder that a crash left half made, because the next pass deletes it', async () => {
  const { approved, open: openAll, read, store } = await open()
  const experimentId = approved()
  const [half, ...whole] = await openAll(experimentId)
  const key = {
    projectKey: store.projectKey,
    kind: ATTEMPT_FOLDER,
    stateId: half.workspaceId
  }
  const { workspaceId: _id, path: _path, ...folder } = half
  store.records.saveState(key, store.records.state(key)?.revision ?? 0, {
    state: { ...folder, phase: 'opening' },
    isOpen: true,
    at: Date.now()
  })
  const { folders } = z
    .object({ folders: z.array(z.object({ workspaceId: z.string() })) })
    .parse(await read({ view: 'folders', experimentId }))
  expect(folders.map(({ workspaceId }) => workspaceId)).toEqual(
    whole.map(({ workspaceId }) => workspaceId)
  )
})

it('always lists an experiment whose folders are open, however old it is', async () => {
  const { act, add, approved, open: openAll, read } = await open()
  const experimentId = approved()
  await openAll(experimentId)
  await act({ action: 'cancel', experimentId })
  for (let count = 0; count < 50; count += 1) {
    add()
  }
  const { experiments } = list.parse(await read({ view: 'list' }))
  expect(experiments).toHaveLength(50)
  expect(experiments[0]).toEqual({ experimentId, folders: 4 })
})

it('says that an experiment can’t go on once one of its cases is erased', async () => {
  const { approved, cases, read } = await open(['alpha', 'beta'])
  const experimentId = approved()
  expect(await read({ view: 'experiment', experimentId })).toMatchObject({
    experiment: { isUnreplayable: false }
  })
  cases.withdraw(cases.list()[0].caseKey, 'owner', 'Holds a secret.')
  expect(await read({ view: 'experiment', experimentId })).toMatchObject({
    experiment: { state: 'attempts', isUnreplayable: true }
  })
})

const ranking = z.object({
  paybackRanking: z.array(
    z.object({
      experimentId: z.string(),
      isEligible: z.boolean(),
      realizedUnitSavingsMicros: z.number().nullable(),
      realizedGrossSavingsMicros: z.number().nullable(),
      delivery: z.object({
        baseline: z.object({
          state: z.string(),
          perSuccessMicros: z.number().nullable()
        }),
        candidate: z.object({
          state: z.string(),
          perSuccessMicros: z.number().nullable()
        })
      }),
      reasons: z.array(z.object({ code: z.string() }))
    })
  )
})

it('joins delivery by revision in the list read, applies a late correction once, and keeps paired reads to counts', async () => {
  const { store, db, secrets, approved, read } = await open()
  const experimentId = approved()
  const plan = attemptPlan(store, experimentId)
  if (!plan) {
    throw new Error('no frozen plan')
  }
  const { frozen } = plan.run
  const ledger = runFixture(frozen, (trial) => scored(trial.armId === 'shorter' ? 1 : 0))
  const verdicts = decideExperiment({
    frozen,
    ledger,
    evaluator: { kind: 'plugin', id: 'evaluator' },
    decidedAt: 10
  })
  saveVerdicts(store.records, store.projectKey, frozen.digest, verdicts, Date.now())
  const entryOf = async (extra: object = {}) => {
    const parsed = ranking.parse(await read({ view: 'list', ...extra }))
    const found = parsed.paybackRanking.find((item) => item.experimentId === experimentId)
    if (!found) {
      throw new Error('no payback entry')
    }
    return found
  }
  expect(await entryOf()).toMatchObject({
    delivery: { baseline: { state: 'absent' }, candidate: { state: 'absent' } }
  })
  expect((await entryOf()).reasons.map(({ code }) => code)).toContain('delivery_unknown')

  const day = 86_400_000
  const now = Date.now()
  const start = now - 10 * day
  const deliveredAt = start + day
  const outcomes = new OutcomeLedger(db, store.projectKey)
  const observations = new RunObservations(db)
  const baselineDef = frozen.plan.baseline.candidate.configuration.definition
  const candidateDef = frozen.plan.candidates[0].candidate.configuration.definition
  const say = (issueKey: string, fact: string, value: string, at: number) => ({
    id: observationId(issueKey, fact, value, at),
    subject: { kind: 'issue' as const, key: issueKey },
    fact,
    value,
    source: 'manual',
    evidence: null,
    by: 'owner',
    note: null,
    occurredAt: at,
    recordedAt: now
  })
  outcomes.write(() => {
    outcomes.addRule(OUTCOME_RULE, 'owner', now)
    outcomes.setTracking(true)
    for (const [issue, runId] of [
      ['SHOP-1', 'run-base'],
      ['SHOP-2', 'run-cand']
    ] as const) {
      const key = outcomes.addIssue({ namespace: 'linear', id: issue, uid: null }, start)
      outcomes.link({
        kind: 'run-issue',
        from: runId,
        to: key,
        state: 'confirmed',
        source: 'manual',
        evidence: null,
        by: 'owner',
        note: null,
        at: start
      })
      outcomes.observe(say(key, 'delivered', 'found', deliveredAt))
      outcomes.observe(say(key, 'checks', 'success', deliveredAt))
      outcomes.observe(say(key, 'review', 'passed', deliveredAt))
      outcomes.observe(say(key, 'task-class', 'review', deliveredAt))
      outcomes.observe(say(key, 'risk', 'low', deliveredAt))
      outcomes.observe(say(key, 'follow-up-clear', 'found', deliveredAt + 8 * day))
    }
  })
  observations.commitRuns(store.projectKey, [
    fixtureRun('run-base', {
      definition: { kind: 'snapshot', ...baselineDef },
      cost: usd('3200000'),
      status: 'completed',
      startedAt: new Date(start).toISOString(),
      finishedAt: new Date(start + 3_600_000).toISOString()
    }),
    fixtureRun('run-cand', {
      definition: { kind: 'snapshot', ...candidateDef },
      cost: usd('2400000'),
      status: 'completed',
      startedAt: new Date(start).toISOString(),
      finishedAt: new Date(start + 3_600_000).toISOString()
    })
  ])

  const joined = await entryOf()
  expect(joined).toMatchObject({
    isEligible: false,
    realizedUnitSavingsMicros: 800_000,
    realizedGrossSavingsMicros: 800_000_000,
    delivery: {
      baseline: { state: 'complete', perSuccessMicros: 3_200_000 },
      candidate: { state: 'complete', perSuccessMicros: 2_400_000 }
    }
  })
  const codes = joined.reasons.map(({ code }) => code)
  expect(codes).not.toContain('delivery_unknown')
  expect(codes).toContain('one_time_unknown')

  const charge = (micros: string) =>
    outcomes.write(() =>
      outcomes.charge({
        operationId: 'referee-1',
        issueKey: 'linear:SHOP-2',
        kind: 'referee',
        currency: 'USD',
        micros,
        source: 'manual',
        evidence: null,
        by: 'owner',
        note: null,
        occurredAt: start,
        recordedAt: now
      })
    )
  charge('600000')
  expect(await entryOf()).toMatchObject({
    realizedUnitSavingsMicros: 200_000,
    delivery: { candidate: { perSuccessMicros: 3_000_000 } }
  })
  charge('600000')
  expect(await entryOf()).toMatchObject({ realizedUnitSavingsMicros: 200_000 })
  charge('0')
  expect(await entryOf()).toMatchObject({
    realizedUnitSavingsMicros: 800_000,
    delivery: { candidate: { perSuccessMicros: 2_400_000 } }
  })

  // An editable volume changes only the projection, never eligibility or the join.
  const scaled = await entryOf({ volume: 5_000 })
  expect(scaled.realizedGrossSavingsMicros).toBe(4_000_000_000)
  expect(scaled.reasons.map(({ code }) => code)).toEqual(codes)
  expect(scaled.delivery).toEqual(joined.delivery)
  // A retracted follow-up is erased evidence: the next read no longer counts that success.
  const clearId = observationId('linear:SHOP-2', 'follow-up-clear', 'found', deliveredAt + 8 * day)
  outcomes.write(() => outcomes.retract(clearId, 'owner', 'Looked too early.', now))
  const retracted = await entryOf()
  expect(retracted.delivery.candidate.state).toBe('no-success')
  expect(retracted.reasons.map(({ code }) => code)).toContain('no_successes')
  expect(retracted.realizedUnitSavingsMicros).toBeNull()

  const pairedContext =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: counts-only reads use only the caller kind.
    {
      invocation: { kind: 'paired', subject: 'phone', projectKeys: [store.projectKey] },
      secrets,
      profile: { directory: async () => ({ path: tmpdir(), generation: 'current' }) }
    } as unknown as Context
  const paired = await readExperiments(
    pairedContext,
    { projectKey: store.projectKey, view: 'list' },
    async (_key, work) => work(db)
  )
  expect(paired).not.toHaveProperty('paybackRanking')
  expect(paired).toHaveProperty('counts')
})

it('reads a foreign-currency candidate delivery as a mismatch and claims no realized saving', async () => {
  const { store, db, approved, read } = await open()
  const experimentId = approved()
  const plan = attemptPlan(store, experimentId)
  if (!plan) {
    throw new Error('no frozen plan')
  }
  const { frozen } = plan.run
  const ledger = runFixture(frozen, (trial) => scored(trial.armId === 'shorter' ? 1 : 0))
  const verdicts = decideExperiment({
    frozen,
    ledger,
    evaluator: { kind: 'plugin', id: 'evaluator' },
    decidedAt: 10
  })
  saveVerdicts(store.records, store.projectKey, frozen.digest, verdicts, Date.now())
  const day = 86_400_000
  const now = Date.now()
  const start = now - 10 * day
  const deliveredAt = start + day
  const outcomes = new OutcomeLedger(db, store.projectKey)
  const say = (issueKey: string, fact: string, value: string, at: number) => ({
    id: observationId(issueKey, fact, value, at),
    subject: { kind: 'issue' as const, key: issueKey },
    fact,
    value,
    source: 'manual',
    evidence: null,
    by: 'owner',
    note: null,
    occurredAt: at,
    recordedAt: now
  })
  outcomes.write(() => {
    outcomes.addRule(OUTCOME_RULE, 'owner', now)
    outcomes.setTracking(true)
    for (const [issue, runId] of [
      ['SHOP-1', 'run-base'],
      ['SHOP-2', 'run-cand']
    ] as const) {
      const key = outcomes.addIssue({ namespace: 'linear', id: issue, uid: null }, start)
      outcomes.link({
        kind: 'run-issue',
        from: runId,
        to: key,
        state: 'confirmed',
        source: 'manual',
        evidence: null,
        by: 'owner',
        note: null,
        at: start
      })
      outcomes.observe(say(key, 'delivered', 'found', deliveredAt))
      outcomes.observe(say(key, 'checks', 'success', deliveredAt))
      outcomes.observe(say(key, 'review', 'passed', deliveredAt))
      outcomes.observe(say(key, 'task-class', 'review', deliveredAt))
      outcomes.observe(say(key, 'risk', 'low', deliveredAt))
      outcomes.observe(say(key, 'follow-up-clear', 'found', deliveredAt + 8 * day))
    }
  })
  new RunObservations(db).commitRuns(store.projectKey, [
    fixtureRun('run-base', {
      definition: {
        kind: 'snapshot',
        ...frozen.plan.baseline.candidate.configuration.definition
      },
      cost: usd('3200000'),
      status: 'completed',
      startedAt: new Date(start).toISOString(),
      finishedAt: new Date(start + 3_600_000).toISOString()
    }),
    fixtureRun('run-cand', {
      definition: {
        kind: 'snapshot',
        ...frozen.plan.candidates[0].candidate.configuration.definition
      },
      cost: { currency: 'EUR', micros: '2400000', quality: 'reported' },
      status: 'completed',
      startedAt: new Date(start).toISOString(),
      finishedAt: new Date(start + 3_600_000).toISOString()
    })
  ])
  const parsed = ranking.parse(await read({ view: 'list' }))
  const entry = parsed.paybackRanking.find((item) => item.experimentId === experimentId)
  if (!entry) {
    throw new Error('no payback entry')
  }
  expect(entry.delivery.baseline.state).toBe('complete')
  expect(entry.delivery.candidate.state).toBe('currency-mismatch')
  expect(entry.realizedUnitSavingsMicros).toBeNull()
  expect(entry.reasons.map(({ code }) => code)).toContain('currency_mismatch')
})

const SEARCH_POLICY: SearchPolicy = {
  workers: 1,
  lineage: 'independent',
  justification: null,
  models: ['model-1'],
  seed: 'seed-1',
  stretchTargets: [],
  leaseMs: 60_000,
  draftBound: { costMicros: 50_000_000, activeMs: 60_000 },
  scoreBound: { costMicros: 500, activeMs: 30_000 },
  bounds: 'enforced',
  hardLimits: []
}

function spentSearchBudget(searchId: string, micros: number) {
  const attempt = {
    attemptId: 'attempt-1',
    laneId: 'lane-1',
    laneOrdinal: 0,
    parentAttemptId: null,
    parentDigest: 'a'.repeat(64),
    model: 'model-1',
    seed: 'seed-1',
    stretchTarget: null,
    state: 'reserved' as const,
    draftTry: 0,
    scoreTry: 0,
    worker: null,
    scratchId: null,
    leaseExpiresAt: null,
    draftDigest: null,
    candidate: null,
    changes: [],
    score: null,
    standing: null,
    isLate: false,
    reasons: []
  }
  const opened = openSearchBudget(
    searchId,
    objectiveWith({
      limits: { costMicros: 100_000_000, activeMs: 100_000, attempts: 20, deadlineAt: 1_000_000 }
    }),
    SEARCH_POLICY
  )
  if (!opened.ok) {
    throw new Error(opened.refusal)
  }
  const reserved = reserveDraft(opened.budget, SEARCH_POLICY, attempt, searchId, 0)
  if (!reserved.ok) {
    throw new Error(reserved.refusal)
  }
  const dispatched = applyBudget(reserved.budget, [
    { type: 'dispatch', opId: draftOperationId(attempt), now: 1 }
  ])
  if (!dispatched.ok) {
    throw new Error(dispatched.refusal)
  }
  const finished = finishOperation(dispatched.budget, draftOperationId(attempt), {
    costMicros: micros,
    quality: 'reported',
    activeMs: 1_000,
    isFinal: true
  })
  if (!finished.ok) {
    throw new Error(finished.refusal)
  }
  return finished.budget
}

const exact = (measurements: Record<string, Measurement>): Record<string, Measurement> =>
  Object.fromEntries(
    Object.entries(measurements).map(([id, measurement]) => [
      id,
      {
        ...measurement,
        uncertainty:
          measurement.value === null
            ? measurement.uncertainty
            : { low: measurement.value, high: measurement.value }
      }
    ])
  )

it('ranks two eligible experiments by the conservative figure the panel shows, against the offline order', async () => {
  const parts = await open()
  const { store, db, add, read } = parts
  const now = Date.now()
  const day = 86_400_000
  const start = now - 10 * day
  const deliveredAt = start + day
  // Synthetic test fixture only: seeds a shortlist approval the recorded path cannot
  // produce. Production approval and provider authority are untouched by this bypass.
  const seedEligible = (
    setup: string,
    candidateCost: number,
    searchId: string,
    searchMicros: number
  ) => {
    const experimentId = add({
      candidates: [{ id: 'shorter', name: 'Shorter setup', setup }]
    })
    const { value } = loadRecorded(store, experimentId)
    const file = value.file
    const candidate = file.candidates[0]
    const shortlist = {
      version: 1 as const,
      id: `shortlist-${searchId}`,
      searchId,
      objectiveDigest: 'a'.repeat(64),
      cohort: { projectKey: store.projectKey, taskClass: 'review', risk: 'low' },
      candidates: [
        {
          id: candidate.id,
          configuration: armConfiguration(candidate),
          parentDigest: configurationDigest(armConfiguration(file.baseline)),
          capabilities: []
        }
      ],
      frozenAt: now
    }
    const digest = shortlistFreezeDigest(shortlist)
    const drafted = draftPlan(store, file, digest)
    const opened = openExperiment(
      store.records,
      { nature: 'measured', enforcesLimits: false },
      { projectKey: store.projectKey, operationId: value.operationId, draft: drafted.draft },
      now
    )
    if (!opened.ok) {
      throw new Error(`experiment not opened: ${opened.reasons.map(({ code }) => code).join(',')}`)
    }
    const current = loadRecorded(store, experimentId)
    saveRecorded(store, experimentId, current.revision, {
      ...current.value,
      approval: { datasetExperimentId: drafted.datasetExperimentId, by: person, at: now }
    })
    const plan = attemptPlan(store, experimentId)
    if (!plan) {
      throw new Error('no frozen plan')
    }
    const { frozen } = plan.run
    const schedule = buildTrialSchedule(frozen)
    const baselineCases = [
      ...new Set(schedule.filter(({ armId }) => armId === 'current').map(({ caseId }) => caseId))
    ].sort()
    const costOf = (trial: { armId: string }) =>
      trial.armId === 'shorter' ? candidateCost : 1_500_000
    const ledger = runFixture(
      frozen,
      (trial) => ({
        measurements: {
          'hidden-tests-passed': {
            value: trial.armId === 'shorter' ? 1 : trial.caseId === baselineCases[0] ? 1 : 0,
            quality: 'reported' as const
          },
          cost: { value: costOf(trial), quality: 'reported' as const },
          time: { value: 1, quality: 'reported' as const }
        }
      }),
      costOf
    )
    const stored = store.records.state(plan.run.key)
    if (!stored) {
      throw new Error('no experiment state')
    }
    store.records.saveState(plan.run.key, stored.revision, {
      state: ledger,
      isOpen: stored.isOpen,
      at: now
    })
    const verdicts = decideExperiment({
      frozen,
      ledger,
      evaluator: { kind: 'plugin', id: 'evaluator' },
      decidedAt: now,
      trialOrigin: () => 'launched'
    }).map((verdict) => ({
      ...verdict,
      outcome: 'eligible' as const,
      reasons: [],
      candidate: {
        ...verdict.candidate,
        constraints: verdict.candidate.constraints.map((c) => ({
          ...c,
          status: 'passed' as const
        })),
        measurements: exact(verdict.candidate.measurements)
      },
      baseline: { ...verdict.baseline, measurements: exact(verdict.baseline.measurements) }
    }))
    saveVerdicts(store.records, store.projectKey, frozen.digest, verdicts, now)
    const state = searchStateSchema.parse({
      version: 1,
      searchId,
      objectiveDigest: 'a'.repeat(64),
      policy: SEARCH_POLICY,
      phase: 'frozen',
      baselineScore: {
        version: 1,
        attemptId: 'attempt-1',
        candidateDigest: 'b'.repeat(64),
        baselineDigest: 'c'.repeat(64),
        scoringDigest: 'd'.repeat(64),
        developmentDigest: 'e'.repeat(64),
        environment: 'f'.repeat(64),
        evaluator: { kind: 'plugin', id: 'evaluator' },
        nature: 'simulated',
        result: { configurationDigest: 'b'.repeat(64), constraints: [], measurements: {} },
        evidence: [
          {
            id: 'evidence-1',
            digest: null,
            quality: 'reported',
            partition: 'development',
            nature: 'simulated',
            origin: 'independent',
            observedAt: now
          }
        ],
        evaluatedAt: now
      },
      attempts: {},
      order: [],
      bestAttemptId: null,
      attemptsSinceProgress: 0,
      budget: spentSearchBudget(searchId, searchMicros),
      shortlist,
      stopReason: null,
      openedAt: now,
      stoppedAt: null
    })
    store.records.openState(
      { projectKey: store.projectKey, kind: 'search', stateId: searchId },
      { documentDigest: null, state, at: now }
    )
    return { experimentId, frozen }
  }
  const first = seedEligible('Alpha setup.', 1_000_000, 'search-a', 35_000_000)
  const second = seedEligible('Beta setup.', 2_000_000, 'search-b', 40_000_000)
  const outcomes = new OutcomeLedger(db, store.projectKey)
  const say = (issueKey: string, fact: string, value: string, at: number) => ({
    id: observationId(issueKey, fact, value, at),
    subject: { kind: 'issue' as const, key: issueKey },
    fact,
    value,
    source: 'manual',
    evidence: null,
    by: 'owner',
    note: null,
    occurredAt: at,
    recordedAt: now
  })
  outcomes.write(() => {
    outcomes.addRule(OUTCOME_RULE, 'owner', now)
    outcomes.setTracking(true)
    for (const issue of ['SHOP-1', 'SHOP-2', 'SHOP-3']) {
      const key = outcomes.addIssue({ namespace: 'linear', id: issue, uid: null }, start)
      outcomes.observe(say(key, 'delivered', 'found', deliveredAt))
      outcomes.observe(say(key, 'checks', 'success', deliveredAt))
      outcomes.observe(say(key, 'review', 'passed', deliveredAt))
      outcomes.observe(say(key, 'task-class', 'review', deliveredAt))
      outcomes.observe(say(key, 'risk', 'low', deliveredAt))
      outcomes.observe(say(key, 'follow-up-clear', 'found', deliveredAt + 8 * day))
    }
  })
  const runFor = (
    runId: string,
    issue: string,
    definition: { id: string; revision: number; digest: string },
    micros: string
  ) => {
    const key = outcomes.addIssue({ namespace: 'linear', id: issue, uid: null }, start)
    outcomes.write(() =>
      outcomes.link({
        kind: 'run-issue',
        from: runId,
        to: key,
        state: 'confirmed',
        source: 'manual',
        evidence: null,
        by: 'owner',
        note: null,
        at: start
      })
    )
    return fixtureRun(runId, {
      definition: { kind: 'snapshot', ...definition },
      cost: usd(micros),
      status: 'completed',
      startedAt: new Date(start).toISOString(),
      finishedAt: new Date(start + 3_600_000).toISOString()
    })
  }
  new RunObservations(db).commitRuns(store.projectKey, [
    runFor(
      'run-base',
      'SHOP-1',
      first.frozen.plan.baseline.candidate.configuration.definition,
      '3200000'
    ),
    runFor(
      'run-alpha',
      'SHOP-2',
      first.frozen.plan.candidates[0].candidate.configuration.definition,
      '3100000'
    ),
    runFor(
      'run-beta',
      'SHOP-3',
      second.frozen.plan.candidates[0].candidate.configuration.definition,
      '2400000'
    )
  ])
  const full = z.object({
    paybackRanking: z.array(
      z.object({
        experimentId: z.string(),
        isEligible: z.boolean(),
        oneTimeMicros: z.number().nullable(),
        projectedNetMicros: z.number().nullable(),
        conservativeProjectedNetMicros: z.number().nullable(),
        realizedUnitSavingsMicros: z.number().nullable(),
        reasons: z.array(z.object({ code: z.string() }))
      })
    )
  })
  const parsed = full.parse(await read({ view: 'list' }))
  const byId = new Map(parsed.paybackRanking.map((item) => [item.experimentId, item]))
  const alpha = byId.get(first.experimentId)
  const beta = byId.get(second.experimentId)
  if (!alpha || !beta) {
    throw new Error('missing payback entries')
  }
  expect(alpha.reasons.map(({ code }) => code)).toEqual([])
  expect(beta.reasons.map(({ code }) => code)).toEqual([])
  expect(alpha.oneTimeMicros).toBe(40_000_000)
  expect(beta.oneTimeMicros).toBe(47_000_000)
  expect(alpha.projectedNetMicros).toBe(1_960_000_000)
  expect(beta.projectedNetMicros).toBe(953_000_000)
  expect(alpha.conservativeProjectedNetMicros).toBe(60_000_000)
  expect(beta.conservativeProjectedNetMicros).toBe(753_000_000)
  expect(alpha.realizedUnitSavingsMicros).toBe(100_000)
  expect(beta.realizedUnitSavingsMicros).toBe(800_000)
  expect(parsed.paybackRanking.slice(0, 2).map(({ experimentId }) => experimentId)).toEqual([
    second.experimentId,
    first.experimentId
  ])
})
