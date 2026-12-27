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
import { decideExperiment } from './experiment-verdict'
import { runFixture, scored } from './experiment-fixtures'
import { saveVerdicts } from './experiment-runner'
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
