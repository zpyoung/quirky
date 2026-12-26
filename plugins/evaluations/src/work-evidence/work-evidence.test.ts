import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { workEvidenceFile as benchmarkWorkEvidenceFile } from '../../../../config/scripts/harness-benchmark/export-work-evidence.mjs'
import {
  WORK_EVIDENCE_FIXTURES,
  WORK_EVIDENCE_START,
  workChat,
  workClaim,
  workTrace
} from '@quirky/plugin-sdk/work-evidence-fixtures'
import type { WorkSpend } from '@quirky/plugin-sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DeliveryOutcomeFixture, usd } from '../contracts/delivery-outcome-fixture'
import { fixtureStage } from '../contracts/run-history-fixture'
import { WorkEvidenceHostFixture } from '../contracts/work-evidence-host-fixture'
import { canonicalDigest } from '../evidence/canonical-digest'
import { expireTraces } from './work-evidence-store'
import { workEvidenceFile } from './work-record'

const {
  standaloneChat,
  interruptedAttempt,
  replacementAttempt,
  replacedConversation,
  openedPullRequest,
  delegatedSpecialist,
  freshlyStartedChat,
  retriedBenchmark
} = WORK_EVIDENCE_FIXTURES
const DOLLAR = 1_000_000

let outcomes: DeliveryOutcomeFixture
let host: WorkEvidenceHostFixture

beforeEach(() => {
  outcomes = new DeliveryOutcomeFixture()
  host = new WorkEvidenceHostFixture(outcomes.db, outcomes.project)
  host.store.follow(true)
})
afterEach(() => outcomes.close())

const dollars = ({ totals }: { totals: readonly { micros: string }[] }) =>
  totals.map(({ micros }) => Number(micros) / DOLLAR)
const taskOf = (part: string) => {
  const found = host
    .work()
    .tasks.find(({ attempts }) => attempts.some(({ id }) => id.includes(part)))
  if (!found) {
    throw new Error(`No task with ${part}`)
  }
  return found
}
const importBenchmark = () =>
  retriedBenchmark.map((record) =>
    host.store.save(record, canonicalDigest('work-record', record), host.now)
  )

/** One stage session in a chat, which Pipelines charges for. */
const stageWith = (sessionId: string, micros: string) =>
  fixtureStage({
    attempts: 1,
    sessions: fixtureStage().sessions.map((session) => ({
      ...session,
      sessionId,
      chargeId: `charge-${sessionId}`,
      cost: usd(micros)
    }))
  })

describe('a standalone chat, a retried benchmark and a pull request that is reverted', () => {
  it('counts each task and each charge once, by task and by attempt', async () => {
    host.put(standaloneChat, openedPullRequest)
    expect(await host.import()).toBe('complete')
    expect(importBenchmark()).toEqual(['saved', 'saved'])

    expect(taskOf('session-standalone')).toMatchObject({
      state: 'verified',
      firstPass: true,
      delivery: 'unknown',
      elapsedMs: 20 * 60_000
    })
    const [benchmark] = host.work().report.benchmarks
    expect(benchmark).toMatchObject({
      tasks: 1,
      states: { verified: 1, failed: 0, unknown: 0 },
      firstPass: { passed: 0, failed: 1, unknown: 0 },
      attempts: { total: 2, verified: 1, unknown: 1 },
      perVerified: { state: 'final', amounts: [{ micros: String(7 * DOLLAR) }] }
    })
    expect(dollars(benchmark?.cost ?? { totals: [] })).toEqual([7])
    expect(dollars(benchmark?.attempts.cost ?? { totals: [] })).toEqual([7])

    outcomes.pullRequest(7, { state: 'open' })
    expect(taskOf('session-pull-request')).toMatchObject({ state: 'verified', delivery: 'open' })
    outcomes.pullRequest(7, { state: 'merged' })
    expect(taskOf('session-pull-request')).toMatchObject({ state: 'verified', delivery: 'merged' })
    expect(host.work().total).toMatchObject({ tasks: 2, states: { verified: 2 } })
    // Nobody could have seen a defect of the chat whose work isn't known to be delivered.
    expect(host.work().total.escaped).toEqual({ found: 0, known: 1, unknown: 1 })

    outcomes.passDays(1)
    outcomes.pullRequest(8, { state: 'merged', title: 'Revert "A change"' }, 'Reverts shop/app#7')
    expect(taskOf('session-pull-request')).toMatchObject({
      state: 'failed',
      reason: 'reverted',
      delivery: 'reverted',
      escaped: ['reverted'],
      firstPass: true
    })
    const { total } = host.work()
    expect(total).toMatchObject({
      tasks: 2,
      states: { verified: 1, failed: 1, unknown: 0 },
      escaped: { found: 1, known: 1 },
      attempts: { total: 2 },
      perVerified: { amounts: [{ micros: String(2 * DOLLAR) }] }
    })
    expect(dollars(total.cost)).toEqual([2])
    expect(dollars(total.attempts.cost)).toEqual([2])
  })

  it('calls reverted work verified after a repair, but delivered only after another merge', async () => {
    host.put(openedPullRequest)
    await host.import()
    outcomes.pullRequest(7, { state: 'merged' })
    outcomes.passDays(1)
    outcomes.pullRequest(8, { state: 'merged' }, 'Reverts shop/app#7')
    const repair = {
      ...workClaim('turn:repair', 0),
      at: outcomes.clock + 60_000
    }
    const url = 'https://github.com/shop/app/pull/9'
    host.put({
      ...openedPullRequest,
      claims: { count: 2, first: workClaim('turn', 20), newest: repair },
      pullRequests: [
        ...(Array.isArray(openedPullRequest.pullRequests) ? openedPullRequest.pullRequests : []),
        { provider: 'github', url, checks: [] }
      ]
    })
    await host.import()
    const repaired = { state: 'verified', escaped: ['reverted'] }
    expect(taskOf('session-pull-request')).toMatchObject({ ...repaired, delivery: 'reverted' })
    outcomes.passDays(1)
    outcomes.pullRequest(9, { state: 'open' })
    expect(taskOf('session-pull-request')).toMatchObject({ ...repaired, delivery: 'reverted' })
    outcomes.pullRequest(9, { state: 'merged' })
    expect(taskOf('session-pull-request')).toMatchObject({ ...repaired, delivery: 'merged' })
    expect(host.work().total).toMatchObject({ tasks: 1, escaped: { found: 1, known: 1 } })
  })

  it('changes nothing when everything is delivered again', async () => {
    host.put(standaloneChat, openedPullRequest)
    await host.import()
    importBenchmark()
    outcomes.pullRequest(7, { state: 'merged' })
    const before = host.work()
    host.reads = []

    await host.import()
    outcomes.pullRequest(7, { state: 'merged' })
    expect(importBenchmark()).toEqual(['duplicate', 'duplicate'])
    expect(host.reads).toEqual([])
    expect(host.work()).toEqual(before)
  })

  it('counts a chat that worked in a pipeline’s stage as that run, and its spend once', async () => {
    host.put(openedPullRequest)
    outcomes.commit(
      'SHOP-1',
      { runId: 'run-1', cost: usd('4000000') },
      {
        stages: [stageWith('session-pull-request', '4000000')],
        pullRequest: { provider: 'github', repo: 'shop/app', number: 7 }
      }
    )
    await outcomes.sync()
    await host.import()
    const { tasks, total } = host.work()
    expect(tasks).toMatchObject([
      {
        state: 'verified',
        issues: ['linear:SHOP-1'],
        pullRequests: [{ key: 'github:shop/app#7' }],
        configuration: 'configuration-1'
      }
    ])
    expect(dollars(total.cost)).toEqual([4])
    expect(dollars(total.attempts.cost)).toEqual([4])
  })
})

describe('what comes late, disagrees or goes away', () => {
  it('takes a late CI result for the same contents, and none for others', async () => {
    const claim = workClaim('turn', 20)
    const pending = {
      ...claim,
      standings: claim.standings.map((standing, at) =>
        at === 0 ? { ...standing, status: 'pending' as const } : standing
      )
    }
    const update = (status: 'passed' | 'failed', input: { kind: string; id: string }) => ({
      check: 'check:unit',
      status,
      reason: null,
      at: WORK_EVIDENCE_START + 30 * 60_000,
      input
    })
    const deliver = async (...updates: ReturnType<typeof update>[]) => {
      const newest = { ...pending, updates }
      host.put(workChat('session-late', { claims: { count: 1, first: newest, newest } }))
      await host.import()
      return taskOf('session-late')
    }
    const other = { kind: 'git-worktree', id: 'b'.repeat(40) }
    const same = { kind: 'git-worktree', id: 'a'.repeat(40) }

    expect(await deliver()).toMatchObject({ state: 'unknown', reason: 'checks-open' })
    expect(await deliver(update('passed', other))).toMatchObject({ state: 'unknown' })
    expect(await deliver(update('passed', same))).toMatchObject({
      state: 'verified',
      firstPass: true
    })
    expect(await deliver(update('passed', same), update('failed', same))).toMatchObject({
      state: 'failed',
      firstPass: false
    })
  })

  it('does not call it verified while the pull request’s own checks fail', async () => {
    host.put({
      ...openedPullRequest,
      pullRequests: [
        {
          provider: 'github',
          url: 'https://github.com/shop/app/pull/7',
          checks: [
            { commit: 'c'.repeat(40), verdict: 'passed' },
            { commit: 'c'.repeat(40), verdict: 'failed' }
          ]
        }
      ]
    })
    await host.import()
    expect(taskOf('session-pull-request')).toMatchObject({ state: 'unknown', reason: 'ci-failed' })
  })

  it('keeps the first record under an ID and trusts neither once another one contradicts it', async () => {
    const [first, second] = retriedBenchmark
    importBenchmark()
    expect(
      host.store.save({ ...second, attempts: first.attempts, claims: first.claims }, 'other', 1)
    ).toBe('conflict')
    host.put(standaloneChat)
    await host.import()
    host.put({
      ...standaloneChat,
      run: { ...standaloneChat.run, createdAt: WORK_EVIDENCE_START + 1 }
    })
    await host.import()

    const { report, total } = host.work()
    expect(report.benchmarks).toMatchObject([
      { tasks: 1, states: { verified: 0, failed: 0, unknown: 1 } }
    ])
    expect(dollars(report.benchmarks[0]?.cost ?? { totals: [] })).toEqual([7])
    expect(total).toMatchObject({ tasks: 1, states: { verified: 0, unknown: 1 } })
  })

  it('fails a try that did not finish, and does not guess which of two undated tries was last', () => {
    const [first, second] = retriedBenchmark
    const save = (record: typeof first) =>
      host.store.save(record, canonicalDigest('work-record', record), host.now)
    const ended = (record: typeof first, end: 'timed-out' | 'unavailable') => ({
      ...record,
      run: { ...record.run, createdAt: { unknown: 'not_recorded' } },
      attempts: record.attempts.map((attempt) => ({
        ...attempt,
        end,
        startedAt: { unknown: 'not_recorded' }
      }))
    })
    save(ended(first, 'timed-out'))
    expect(taskOf('try-1')).toMatchObject({
      state: 'failed',
      reason: 'did-not-finish',
      firstPass: false
    })
    save(second)
    expect(taskOf('try-1')).toMatchObject({ state: 'unknown', reason: 'order-unknown' })

    host.store.forget('benchmark')
    save(ended(first, 'unavailable'))
    expect(taskOf('try-1')).toMatchObject({ state: 'unknown', reason: 'not-claimed' })
    save(second)
    expect(taskOf('try-1')).toMatchObject({ state: 'verified', firstPass: false })
  })

  it('counts a repair after a reopened issue as verified again, with the defect still counted', async () => {
    outcomes.commit('SHOP-1', { runId: 'run-1', cost: usd('1000000') })
    await outcomes.sync()
    const status = (value: string) => outcomes.say('SHOP-1', 'issue-status', value)
    status('done')
    outcomes.passDays(1)
    status('todo')
    expect(host.work().tasks).toMatchObject([{ state: 'failed', reason: 'reopened' }])

    outcomes.commit('SHOP-1', {
      runId: 'run-2',
      startedAt: '2026-08-04T10:00:00.000Z',
      finishedAt: '2026-08-04T11:00:00.000Z',
      cost: usd('2000000')
    })
    await outcomes.sync()
    const { total } = host.work()
    expect(total).toMatchObject({
      tasks: 1,
      states: { verified: 1 },
      escaped: { found: 1 },
      firstPass: { passed: 0, failed: 1 }
    })
    expect(dollars(total.cost)).toEqual([3])
  })

  it('leaves an expired and an erased trace’s cost missing, never zero, and keeps what was verified', async () => {
    host.put(standaloneChat, openedPullRequest)
    await host.import()
    expect(host.work().total.perVerified).toMatchObject({ state: 'final', missingCharges: 0 })

    host.erased.add('collection-1')
    await host.import()
    expect(host.holdings.at(-1)).toEqual(['collection-1'])
    await host.import()
    expect(host.holdings.at(-1)).toEqual([])
    const { total, report } = host.work()
    expect(total).toMatchObject({
      tasks: 2,
      states: { verified: 2 },
      cost: { totals: [], unpriced: 2 },
      perVerified: { state: 'no-cost' }
    })
    expect(report.traces).toEqual([{ state: 'erased', attempts: 2 }])
  })

  it('expires a trace by its own date, also while the host cannot be asked', async () => {
    host.put(standaloneChat)
    await host.import()
    host.isAvailable = false
    host.now = WORK_EVIDENCE_START + 14 * 24 * 60 * 60_000
    expect(await host.import()).toBe('unavailable')
    expect(host.work().total.cost.unpriced).toBe(0)
    expireTraces(outcomes.db, host.now)
    expect(taskOf('session-standalone')).toMatchObject({
      state: 'verified',
      attempts: [{ trace: 'expired' }]
    })
    expect(host.work().total.cost).toMatchObject({ totals: [], unpriced: 1 })
    expect(host.store.importState().state).toBe('unavailable')
  })

  it('keeps an imported trace when Observe is merely off, and drops one that is no longer shared', async () => {
    const withTrace = (state: 'off' | 'not-shared') =>
      host.put({
        ...standaloneChat,
        attempts: standaloneChat.attempts.map((attempt) => ({ ...attempt, trace: { state } }))
      })
    host.put(standaloneChat)
    await host.import()
    withTrace('off')
    await host.import()
    expect(dollars(host.work().total.cost)).toEqual([1])
    withTrace('not-shared')
    await host.import()
    expect(host.work().total.cost).toMatchObject({ totals: [], unpriced: 1 })
    expect(host.store.collections()).toEqual([])
  })

  it('deletes what was deleted on the host, only after a whole pass', async () => {
    host.put(standaloneChat, openedPullRequest, replacementAttempt)
    host.room = 1
    host.withheld = 3
    await host.import()
    expect(host.store.importState()).toMatchObject({ withheld: 3, removed: 0, state: 'ok' })

    host.records.delete(standaloneChat.id)
    host.isAvailable = false
    await host.import()
    expect(host.work().tasks).toHaveLength(3)
    host.isAvailable = true
    await host.import()
    expect(host.work().tasks).toHaveLength(2)
    expect(host.store.importState().removed).toBe(1)
  })
})

describe('an interrupted attempt, its replacement and a delivered revision', () => {
  /** The issue's first run was interrupted, and the second delivered. */
  async function deliver({ attributed }: { attributed: boolean }) {
    outcomes.commit(
      'SHOP-1',
      { runId: 'run-1', status: 'stopped', cost: usd('3000000') },
      { stages: [{ ...stageWith('session-interrupted', '3000000'), checks: [] }], reviews: [] }
    )
    outcomes.commit(
      attributed ? 'SHOP-1' : null,
      {
        runId: 'run-2',
        startedAt: '2026-08-01T10:40:00.000Z',
        finishedAt: '2026-08-01T11:10:00.000Z',
        cost: usd('1000000')
      },
      {
        stages: [stageWith('session-replacement', '1000000')],
        ...(attributed ? { pullRequest: { provider: 'github', repo: 'shop/app', number: 9 } } : {})
      }
    )
    await outcomes.sync()
    outcomes.pullRequest(9, { state: 'merged' })
    host.put(interruptedAttempt, replacementAttempt)
    await host.import()
  }

  it('is one task that the replacement verified, at the cost of both', async () => {
    await deliver({ attributed: true })
    const { tasks, total } = host.work()
    expect(tasks).toMatchObject([
      {
        state: 'verified',
        firstPass: false,
        delivery: 'merged',
        issues: ['linear:SHOP-1'],
        attempts: [
          { verdict: { state: 'unknown', reason: 'interrupted' } },
          { verdict: { state: 'verified' } }
        ]
      }
    ])
    expect(total).toMatchObject({
      tasks: 1,
      states: { verified: 1, failed: 0, unknown: 0 },
      attempts: { total: 2, verified: 1, unknown: 1 }
    })
    expect(dollars(total.cost)).toEqual([4])
    expect(outcomes.issue('SHOP-1')).toMatchObject({ runs: [{}, {}] })
  })

  it('keeps every attempt of a chat that went on with another agent after it was read', async () => {
    host.put(openedPullRequest)
    await host.import()
    outcomes.pullRequest(7, { state: 'merged' })
    expect(taskOf('session-pull-request')).toMatchObject({ state: 'verified', firstPass: true })
    const [first] = openedPullRequest.attempts
    if (!first) {
      throw new Error('Expected an attempt')
    }
    const second = {
      ...first,
      id: 'other-agent',
      agent: 'claude',
      startedAt: WORK_EVIDENCE_START + 60 * 60_000,
      trace: workTrace('other-agent', 2 * DOLLAR)
    }
    const goOnWith = async (...attempts: (typeof first)[]) => {
      host.put({ ...openedPullRequest, attempts })
      await host.import()
      return host.work().total
    }
    const unclaimed = { verified: 0, unknown: 1 }
    const moved = await goOnWith({ ...first, end: 'replaced' }, second)
    expect(moved).toMatchObject({
      tasks: 1,
      states: unclaimed,
      firstPass: { passed: 0 },
      attempts: { total: 2, replaced: 1 }
    })
    expect(taskOf('other-agent').reason).toBe('not-claimed-since')
    expect(dollars(moved.cost)).toEqual([3])
    // The first agent goes on, but the second one worked after the claim.
    expect((await goOnWith({ ...second, end: 'replaced' }, first)).states).toMatchObject(unclaimed)

    // A rewind took the second agent out of the chat, but not what it did or cost.
    const rewound = await goOnWith(first)
    expect(rewound).toMatchObject({ attempts: { total: 2, replaced: 1 }, firstPass: { passed: 0 } })
    expect(dollars(rewound.cost)).toEqual([3])
  })

  it('counts a chat whose program never started as unknown, by task and by attempt', async () => {
    host.put(standaloneChat, {
      ...interruptedAttempt,
      attempts: [],
      configurations: []
    })
    await host.import()
    expect(host.store.importState()).toMatchObject({ state: 'ok', unreadable: 0 })
    expect(host.work().total).toMatchObject({
      tasks: 2,
      states: { verified: 1, unknown: 1 },
      attempts: { total: 2, verified: 1, unknown: 1 },
      cost: { unpriced: 1 },
      perVerified: { missingCharges: 1 }
    })
    host.reads = []
    await host.import()
    expect(host.reads).toEqual([])
  })

  it('leaves a missing attribution unknown, and joins nothing by time', async () => {
    await deliver({ attributed: false })
    expect(taskOf('charge-session-interrupted')).toMatchObject({
      state: 'unknown',
      reason: 'interrupted',
      delivery: 'unknown'
    })
    expect(taskOf('charge-session-replacement')).toMatchObject({
      state: 'verified',
      delivery: 'unknown',
      issues: [],
      pullRequests: []
    })
    expect(host.work().total).toMatchObject({ tasks: 2, states: { verified: 1, unknown: 1 } })
  })

  it('counts a conversation that replaced a lost one as a second attempt of the same task', async () => {
    host.put(replacedConversation)
    await host.import()
    const { total } = host.work()
    expect(total).toMatchObject({
      tasks: 1,
      states: { verified: 1 },
      firstPass: { passed: 0, failed: 1 },
      attempts: { total: 2, verified: 1, replaced: 1 }
    })
    expect(dollars(total.cost)).toEqual([2])
  })

  it('never verifies more, or drops a task, because of a retry or a gap in a trace', async () => {
    host.put(standaloneChat, interruptedAttempt)
    await host.import()
    const before = host.work().total
    expect(before).toMatchObject({ tasks: 2, states: { verified: 1, unknown: 1 } })

    host.put({
      ...interruptedAttempt,
      attempts: interruptedAttempt.attempts.map((attempt) => ({
        ...attempt,
        trace: {
          ...workTrace(attempt.id, 0),
          state: 'partial',
          lost: 40,
          interventions: { unknown: 'trace_incomplete' }
        }
      }))
    })
    host.put({
      ...standaloneChat,
      attempts: standaloneChat.attempts.map((attempt) => ({
        ...attempt,
        trace: { state: 'missing' }
      }))
    })
    await host.import()
    const gap = host.work().total
    expect(gap).toMatchObject({ tasks: before.tasks, states: before.states })
    expect(gap.cost.quality).toBe('partial')
    expect(gap.people).toMatchObject({ missing: 2, counted: 0 })

    // The chat starts again and claims nothing, so what it claimed before isn't its result any more.
    host.put({
      ...standaloneChat,
      attempts: [
        ...standaloneChat.attempts.map((attempt) => ({ ...attempt, end: 'replaced' as const })),
        ...standaloneChat.attempts.map((attempt) => ({
          ...attempt,
          id: 'session-standalone-2',
          startedAt: WORK_EVIDENCE_START + 60 * 60_000,
          origin: 'replacement' as const,
          end: 'interrupted' as const
        }))
      ]
    })
    await host.import()
    expect(host.work().total).toMatchObject({
      tasks: before.tasks,
      states: { verified: 0, unknown: 2 },
      attempts: { total: 3 }
    })
  })
})

describe('a chat that hands out work or is started over', () => {
  const askedBySpecialist = (spend: Partial<WorkSpend>) => ({
    ...delegatedSpecialist,
    attempts: delegatedSpecialist.attempts.map((attempt) => ({
      ...attempt,
      trace:
        'collection' in attempt.trace
          ? { ...attempt.trace, spend: { ...attempt.trace.spend, ...spend } }
          : attempt.trace
    }))
  })

  it('counts a specialist as a part of its lead’s attempt, and its cost once', async () => {
    host.put(standaloneChat, delegatedSpecialist)
    await host.import()
    const { tasks, total, report } = host.work()
    expect(tasks).toMatchObject([{ state: 'verified', firstPass: true, interventions: 0 }])
    expect(total).toMatchObject({ tasks: 1, attempts: { total: 1, verified: 1 } })
    expect(dollars(total.cost)).toEqual([1.5])
    expect(dollars(total.attempts.cost)).toEqual([1.5])
    expect(report.traces).toEqual([{ state: 'recorded', attempts: 1 }])

    host.put(askedBySpecialist({ prices: [], unpriced: 1 }))
    await host.import()
    expect(dollars(host.work().total.cost)).toEqual([1])
    expect(host.work().total).toMatchObject({ tasks: 1, perVerified: { missingCharges: 1 } })

    host.records.delete(standaloneChat.id)
    await host.import()
    expect(host.work().total).toMatchObject({ tasks: 0, attempts: { total: 0 } })
  })

  it('adds what a specialist cost to the run its lead was a stage of', async () => {
    host.put(standaloneChat, delegatedSpecialist)
    outcomes.commit(
      'SHOP-1',
      { runId: 'run-1', cost: usd('4000000') },
      { stages: [stageWith('session-standalone', '4000000')] }
    )
    await outcomes.sync()
    await host.import()
    const { total } = host.work()
    expect(total).toMatchObject({ tasks: 1, attempts: { total: 1 } })
    expect(dollars(total.cost)).toEqual([4.5])
    expect(dollars(total.attempts.cost)).toEqual([4.5])
  })

  it('takes a fresh start as another attempt at the same task, also once the first is gone', async () => {
    host.put(interruptedAttempt, freshlyStartedChat)
    await host.import()
    const { tasks, total } = host.work()
    expect(tasks).toMatchObject([
      { state: 'verified', firstPass: false, attempts: [{ end: 'interrupted' }, {}] }
    ])
    expect(dollars(total.cost)).toEqual([4])

    host.records.delete(interruptedAttempt.id)
    await host.import()
    expect(host.work().tasks).toMatchObject([
      { state: 'verified', firstPass: false, attempts: [{}] }
    ])
  })
})

it('shows no defects as unknown while nobody follows what becomes of delivered work', async () => {
  host.put(standaloneChat, openedPullRequest)
  await host.import()
  outcomes.pullRequest(7, { state: 'merged' })
  const seen = () => host.work().total.escaped
  expect(seen()).toEqual({ found: 0, known: 1, unknown: 1 })
  outcomes.observations.setObserving(outcomes.project, false)
  expect(seen()).toEqual({ found: 0, known: 0, unknown: 2 })
  outcomes.observations.setObserving(outcomes.project, true)
  outcomes.ledger.setTracking(false)
  expect(seen()).toEqual({ found: 0, known: 0, unknown: 2 })
  expect(host.work().report.associations.corrections).toMatchObject([
    { tasks: 2, escaped: { found: 0, known: 0 } }
  ])
})

it('labels what was seen together, with what is unknown in each group', async () => {
  host.put(standaloneChat, interruptedAttempt, {
    ...workChat('session-corrected'),
    corrections: [{ id: 'correction-1', state: 'settled' }],
    attempts: standaloneChat.attempts.map((attempt) => ({
      ...attempt,
      id: 'session-corrected-1',
      configuration: { unknown: 'several_configurations' }
    }))
  })
  await host.import()
  const { associations } = host.work().report
  expect(associations.configurations).toMatchObject([
    { configuration: { harness: 'pi-bolt', version: '1.7.2' }, tasks: 2, verified: 1, unknown: 1 },
    { configuration: null, tasks: 1, verified: 1 }
  ])
  expect(associations.corrections).toMatchObject([
    { corrected: false, tasks: 2 },
    { corrected: true, tasks: 1 }
  ])
})

it('ingests the stored real redacted baseline twice and conflicts on a changed variant', () => {
  const stored = JSON.parse(
    readFileSync(
      join(
        import.meta.dirname,
        '../../../../config/scripts/harness-benchmark/fixtures/pipeline-exercise/baseline.json'
      ),
      'utf8'
    )
  )
  const file = workEvidenceFile.parse(benchmarkWorkEvidenceFile([stored, stored]))
  expect(file.records).toHaveLength(60)
  const saveAll = (records: typeof file.records) =>
    records.map((record) =>
      host.store.save(record, canonicalDigest('work-record', record), host.now)
    )
  expect(saveAll(file.records)).toEqual(Array.from({ length: 60 }, () => 'saved'))
  expect(saveAll(file.records)).toEqual(Array.from({ length: 60 }, () => 'duplicate'))
  const conflicting = JSON.parse(JSON.stringify(file.records[0])) as (typeof file.records)[number]
  conflicting.elapsedMs = 999_999
  expect(host.store.save(conflicting, canonicalDigest('work-record', conflicting), host.now)).toBe(
    'conflict'
  )
  const benchmarks = host.work().report.benchmarks
  expect(benchmarks).toHaveLength(4)
  expect(benchmarks.reduce((sum, { attempts }) => sum + attempts.total, 0)).toBe(60)
  expect(benchmarks.some(({ arm }) => arm?.includes('synthetic') === true)).toBe(true)
  expect(benchmarks.some(({ arm }) => arm?.includes('live') === true)).toBe(true)
})
