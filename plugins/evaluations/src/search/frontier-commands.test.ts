import { expect, it, onTestFinished } from 'vitest'
import { openDatasetFixture, smallCase } from '../contracts/dataset-fixture'
import type { DatasetContext, WithProjectDb } from '../dataset/dataset-commands'
import { evaluationVerdictDigest } from '../evidence/evaluation-verdict'
import { fixtureCases, freezeFixture, runFixture, scored } from '../experiments/experiment-fixtures'
import { PLAN_DOCUMENT, VERDICT_DOCUMENT } from '../experiments/experiment-run'
import { decideExperiment } from '../experiments/experiment-verdict'
import { openRecords } from '../records/sealed-records'
import { changeFrontiers, readFrontiers } from './frontier-commands'
import { frontierRulesFrom, publishSettled } from './frontier-publishing'
import type { FrontierEntry, FrontierRules } from './frontier-records'
import {
  A,
  B,
  BASELINE,
  C,
  entry,
  rules as exampleRules,
  specExample
} from './frontier-scenario.fixture'
import { loadFrontier, publishFrontier } from './frontier-store'

const projectKey = 'project:shop'
const cohort = { ...exampleRules.basis.cohort, projectKey }
const basis = { ...exampleRules.basis, cohort }
const rules: FrontierRules = { ...exampleRules, basis }
const example = specExample.map((item) => ({ ...item, basis }))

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
  const publish = (
    changes: Partial<FrontierRules> = {},
    entries: FrontierEntry[] = example,
    now = 20
  ) => {
    const published = publishFrontier(
      records,
      projectKey,
      { rules: { ...rules, ...changes }, entries, baselineDigest: BASELINE },
      now
    )
    if (!published.ok) {
      throw new Error(published.reasons.map(({ code }) => code).join())
    }
    return { frontierId: published.key.stateId, ...published }
  }
  return {
    ...datasets,
    records,
    publish,
    read: (input: object, caller: Caller = { kind: 'desktop' }) =>
      readFrontiers(callerOf(caller), { projectKey, ...input }, withProjectDb),
    act: (input: object, caller: Caller = { kind: 'desktop' }) =>
      changeFrontiers(callerOf(caller), { projectKey, ...input }, withProjectDb)
  }
}

it('names the chosen candidate once, and refuses one from a comparison that was replaced', async () => {
  const { act, publish, read } = await open()
  const { frontierId, digest } = publish()
  const name = (seen: string, choice: string) =>
    act({ action: 'name-candidate', frontierId, digest: seen, choice })

  // Another result arrives while the comparison is on screen.
  const later = { ...entry(C, [0.9, 0.2, 1], { evidenceId: 'later', decidedAt: 12 }), basis }
  const { digest: current } = publish({}, [later], 25)
  expect(await name(digest, B)).toMatchObject({ reasons: [{ code: 'frontier_replaced' }] })
  expect(await read({ view: 'frontier', frontierId })).toMatchObject({ candidate: null })

  expect(await name(current, B)).toEqual({ ok: true })
  expect(await name(current, A)).toMatchObject({ reasons: [{ code: 'intended_already_frozen' }] })
  expect(await read({ view: 'frontier', frontierId })).toMatchObject({
    candidate: { name: B.slice(0, 8), namedBy: 'owner' }
  })
  expect(await read({ view: 'list' })).toMatchObject({
    count: 1,
    frontiers: [{ frontierId, best: 3, candidates: 4, candidate: B.slice(0, 8) }]
  })
})

it('names no candidate from development cases', async () => {
  const { act, publish, read } = await open()
  const development = { ...basis, partition: 'development' as const }
  const { frontierId, digest } = publish(
    { basis: development },
    example.map((item) => ({ ...item, basis: development }))
  )
  expect(await act({ action: 'name-candidate', frontierId, digest, choice: B })).toMatchObject({
    reasons: [{ code: 'partition_cannot_choose', subject: 'development' }]
  })
  const shown = await read({ view: 'frontier', frontierId })
  expect(shown).toMatchObject({
    problems: [{ code: 'partition_cannot_choose', subject: 'development' }]
  })
  expect(JSON.stringify(shown)).not.toContain('"canChoose":true')
})

it('withdraws a candidate or its provider everywhere, with the reason a person gave', async () => {
  const { act, publish, read, records } = await open()
  const first = publish()
  const second = publish({ id: 'another-floor' })
  const { frontierId } = first
  const withdraw = (input: object) =>
    act({ action: 'withdraw', frontierId, note: 'It leaks tokens.', ...input })

  expect(await withdraw({ kind: 'candidate-withdrawn', subject: BASELINE })).toMatchObject({
    problem: 'frontier_unknown'
  })
  expect(await withdraw({ kind: 'provider-drift', subject: B })).toMatchObject({
    problem: 'frontier_unknown'
  })
  await expect(withdraw({ kind: 'candidate-withdrawn', subject: B, note: '  ' })).rejects.toThrow()

  expect(await withdraw({ kind: 'candidate-withdrawn', subject: B })).toEqual({ ok: true })
  for (const { key } of [first, second]) {
    expect(await read({ view: 'frontier', frontierId: key.stateId })).toMatchObject({
      rows: expect.arrayContaining([
        expect.objectContaining({
          configuration: B,
          standing: 'withdrawn',
          withdrawal: expect.objectContaining({
            kind: 'candidate-withdrawn',
            note: 'It leaks tokens.'
          })
        })
      ])
    })
    expect(loadFrontier(records, key)?.record.events).toMatchObject([
      { by: { kind: 'user', id: 'owner' } }
    ])
  }

  const { providers } = basis
  expect(await withdraw({ kind: 'provider-drift', subject: providers })).toEqual({ ok: true })
  const shown = await read({ view: 'frontier', frontierId })
  expect(shown).toMatchObject({ best: 0, rowCount: 5 })
})

it('shows a paired device a count and takes decisions from the owner only', async () => {
  const { act, publish, read } = await open()
  const { frontierId, digest } = publish()
  const phone = { kind: 'paired-device' } as const
  expect(await read({ view: 'list' }, phone)).toEqual({ count: 1 })
  await expect(read({ view: 'frontier', frontierId }, phone)).rejects.toThrow('scope_denied')
  await expect(read({ view: 'entry', frontierId, configuration: B }, phone)).rejects.toThrow(
    'scope_denied'
  )

  const agent = {
    kind: 'desktop',
    source: { agent: 'agent', session: 's', workspace: 'w' }
  } as const
  const decisions = [
    { action: 'name-candidate', frontierId, digest, choice: B },
    { action: 'withdraw', frontierId, kind: 'candidate-withdrawn', subject: B, note: 'No.' }
  ]
  for (const caller of [phone, agent]) {
    for (const decision of decisions) {
      await expect(act(decision, caller)).rejects.toThrow('scope_denied')
    }
  }
  expect(await read({ view: 'frontier', frontierId })).toMatchObject({ digest, candidate: null })
})

it('leads from a candidate to every experiment that measured it, by the name in its plan', async () => {
  const { read, records } = await open()
  const frozen = freezeFixture({ experimentId: 'experiment-7', cases: fixtureCases(20) })
  const ledger = runFixture(frozen, ({ armId }) => scored(armId === 'candidate' ? 1 : 0))
  const evaluator = { kind: 'plugin', id: 'evaluator' } as const
  const [verdict] = decideExperiment({ frozen, ledger, evaluator, decidedAt: 10 })
  records.putDocument(projectKey, PLAN_DOCUMENT, frozen.digest, frozen.plan, 10)
  const verdictDigest = evaluationVerdictDigest(verdict)
  records.putDocument(projectKey, VERDICT_DOCUMENT, verdictDigest, verdict, 10)
  const settledRules = frontierRulesFrom(frozen.plan, 1)
  const published = publishSettled(records, projectKey, verdict, settledRules, 20)
  if (!published.ok) {
    throw new Error('not_published')
  }
  const { stateId: frontierId } = published.key
  const configuration = verdict.candidate.configurationDigest

  expect(await read({ view: 'frontier', frontierId })).toMatchObject({
    rows: [
      { name: 'baseline', isBaseline: true },
      { name: 'candidate', configuration }
    ]
  })
  expect(await read({ view: 'entry', frontierId, configuration })).toMatchObject({
    row: { name: 'candidate' },
    parent: 'baseline',
    resultCount: 1,
    results: [
      {
        experimentId: 'experiment-7',
        intendedChange: frozen.plan.intendedChange,
        coverage: { units: 20, completePairs: 20, plannedPairs: 20 },
        measurements: { 'verified-correct': { value: 1 } }
      }
    ]
  })
})

it('says that a damaged comparison can’t be shown and still lists the others', async () => {
  const { db, publish, read } = await open()
  const damaged = publish()
  const { frontierId } = publish({ id: 'another-floor' })
  db.db.prepare('DELETE FROM evaluation_documents WHERE digest = ?').run(damaged.digest)
  expect(await read({ view: 'list' })).toMatchObject({
    count: 2,
    frontiers: expect.arrayContaining([
      { frontierId: damaged.frontierId, isDamaged: true },
      expect.objectContaining({ frontierId, best: 3 })
    ])
  })
  expect(await read({ view: 'frontier', frontierId: damaged.frontierId })).toMatchObject({
    problem: 'frontier_changed_in_store'
  })
})

it('withdraws what a shortlist and a search measured with a case that is erased', async () => {
  const { admit, cases, experiments, partitions, publish, records } = await open()
  const caseKey = admit(smallCase('sum', 'defect'))
  admit(smallCase('list', 'defect', 3))
  admit(smallCase('list', 'clean-control', 3))
  const { freezeId } = partitions.freeze({ sum: 'development', list: 'validation' }, 'owner')
  const publishFor = (purpose: 'search' | 'shortlist') => {
    const { experimentId } = experiments.register(freezeId, purpose, ['candidate-a'])
    const measured = { ...basis, dataset: experiments.dataset(experimentId) }
    return publish(
      { id: purpose, basis: measured },
      example.map((item) => ({ ...item, basis: measured }))
    ).key
  }
  const [search, shortlist] = [publishFor('search'), publishFor('shortlist')]
  const standings = (key: typeof search) => [
    ...new Set(loadFrontier(records, key)?.record.rows.map(({ standing }) => standing))
  ]

  cases.withdraw(caseKey, 'owner', 'It names a customer.')
  expect(standings(search)).toEqual(['withdrawn'])
  expect(standings(shortlist)).toContain('frontier')
  const validation = cases.list().find(({ facts }) => facts.family === 'list')
  cases.withdraw(validation?.caseKey ?? '', 'owner', 'It names a customer.')
  expect(standings(shortlist)).toEqual(['withdrawn'])
})
