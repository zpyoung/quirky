import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { WORK_EVIDENCE_FIXTURES } from '@quirky/plugin-sdk/work-evidence-fixtures'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { DeliveryOutcomeFixture, OUTCOME_RULE } from '../contracts/delivery-outcome-fixture'
import { readWork } from '../work-evidence/work-evidence-commands'
import { WorkEvidenceStore } from '../work-evidence/work-evidence-store'
import { EvaluationsDb } from '../store/evaluations-db'
import evaluations from '../worker'
import { REVISION, FixtureLoopHistory } from './loop-scenario.fixture'
import { StoredLoops } from './loop-store'
import { recordTaskFamily } from '../proposals/task-families'

const PROJECT = 'project:shop'
const DAY = 86_400_000
const { contributes } = z
  .object({ contributes: z.object({ commands: z.array(z.object({ id: z.string() })) }) })
  .parse(JSON.parse(readFileSync(resolve(import.meta.dirname, '../../quirky-plugin.json'), 'utf8')))

const outcome = z.object({ state: z.string(), from: z.string(), reason: z.string() })
const listing = z.object({
  counts: z.object({ loops: z.number(), outcomes: z.record(z.string(), z.number()) }),
  history: z.object({ completeAt: z.number().nullable(), problem: z.string().nullable() }),
  loops: z.array(z.object({ loopId: z.string(), ended: z.string().nullable(), outcome }))
})

let profile: string
let delivery: DeliveryOutcomeFixture
let host: FixtureLoopHistory
let invoke: Awaited<ReturnType<typeof preparePlugin>>

const contextAs = (invocation: object, approved: readonly string[] = [PROJECT]) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands need only these host capabilities.
  ({
    invocation: { subject: 'owner', projectKeys: [PROJECT], ...invocation },
    profile: { directory: async () => ({ path: profile, generation: 'current' }) },
    projects: { catalog: async () => ({ approved: [...approved], projects: [], folders: [] }) },
    jobs: { checkpoint: async () => ({ ok: true }) },
    secrets: { get: async () => ({ value: null }), set: async () => ({ ok: true }) },
    requests: {
      send: async () => ({ available: false, reason: 'not_installed' })
    },
    loopHistory: host
  }) as unknown as Context
const desktop = () => contextAs({ kind: 'desktop' })

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-08-01T12:00:00.000Z') })
  profile = mkdtempSync(join(tmpdir(), 'evaluations-loops-'))
  delivery = new DeliveryOutcomeFixture(profile, {
    ...OUTCOME_RULE,
    requireChecks: false,
    requireReview: false
  })
  host = new FixtureLoopHistory()
  invoke = await preparePlugin(
    evaluations,
    contributes.commands.map(({ id }) => id),
    ['pullRequest.observed']
  )
})
afterEach(() => {
  evaluations.dispose?.()
  delivery.close()
  vi.useRealTimers()
  rmSync(profile, { recursive: true, force: true })
})

const act = (input: object, context = desktop()) =>
  invoke('loops.act', context, { projectKey: PROJECT, ...input })
const list = async () =>
  listing.parse(await invoke('loops.read', desktop(), { projectKey: PROJECT, view: 'list' }))
const outcomeOf = async (loopId: string) =>
  (await list()).loops.find((loop) => loop.loopId === loopId)?.outcome
const later = async (loopId: string) =>
  z
    .object({ laterProblem: z.boolean() })
    .parse(await invoke('loops.read', desktop(), { projectKey: PROJECT, view: 'loop', loopId }))
    .laterProblem
const link = (loopId: string, issue: string | null, context = desktop()) =>
  act({ action: 'link', loopId, issue, note: 'This loop did it.' }, context)
/** The background sharing pass, gated in production by the host grant catalog. */
const tick = (context = desktop()) =>
  invoke('work.tick', context, { lease: { jobId: 'job-1', token: 'token-1' } })
/** Sync state reopened from disk, as a restarted worker sees it. */
const storedLoop = (loopId: string) => {
  const db = new EvaluationsDb(profile)
  try {
    return new StoredLoops(db, PROJECT).get(loopId)
  } finally {
    db.close()
  }
}
/** Delivers the issue now and looks at it again after the window. */
function deliver(issue: string) {
  delivery.clock = Date.now()
  delivery.say(issue, 'delivered')
  delivery.passDays(8)
  delivery.say(issue, 'follow-up-clear')
  vi.setSystemTime(delivery.clock)
}
const addIssue = (id: string) =>
  delivery.ledger.write(() =>
    delivery.ledger.addIssue({ namespace: 'linear', id, uid: null }, Date.now())
  )

const linkPullRequest = () =>
  delivery.ledger.write(() =>
    delivery.ledger.link({
      kind: 'pull-request-issue',
      from: 'github:shop/app#7',
      to: 'linear:SHOP-1',
      state: 'confirmed',
      source: 'owner',
      evidence: null,
      by: 'owner',
      note: 'It is for this issue.',
      at: Date.now()
    })
  )

it('shares nothing while the project grant is revoked mid-loop, then catches up once on re-enable', async () => {
  host.add('a', { state: 'open', outcome: null })
  await tick()
  expect(storedLoop('a')?.summary).toMatchObject({ revision: REVISION, iterations: 3 })
  const readsAfterGrant = host.reads.length
  expect(readsAfterGrant).toBeGreaterThan(0)

  // the loop goes on without sharing: the host record moves, evaluations does not
  const caughtUp = '2'.repeat(64)
  host.add('a', { revision: caughtUp, state: 'ended', outcome: 'verified', iterations: 4 })
  vi.setSystemTime(Date.now() + 6 * 60_000)
  await tick(contextAs({ kind: 'desktop' }, []))
  expect(host.reads).toHaveLength(readsAfterGrant)
  expect(host.records.get('a')).toMatchObject({ revision: caughtUp, iterations: 4 })
  expect(storedLoop('a')?.summary).toMatchObject({ revision: REVISION, iterations: 3 })

  // re-enable catches up from the reopened store, once: one loop, one outcome
  await tick()
  expect(storedLoop('a')?.summary).toMatchObject({ revision: caughtUp, iterations: 4 })
  const { counts } = await list()
  expect(counts).toMatchObject({
    loops: 1,
    outcomes: { confirmed: 0, failed: 0, pending: 0, unknown: 1 }
  })
})

it('never takes a loop’s own word: verified without a linked issue is unknown', async () => {
  host.add('a')
  await act({ action: 'read-now' })
  const { counts, loops } = await list()
  expect(loops[0]).toMatchObject({
    ended: 'verified',
    outcome: { state: 'unknown', reason: 'issue_not_linked' }
  })
  expect(counts.outcomes).toEqual({ confirmed: 0, failed: 0, pending: 0, unknown: 1 })
})

it('takes the outcome from the linked issue, under the project’s rule', async () => {
  host.add('a')
  addIssue('SHOP-1')
  await act({ action: 'read-now' })
  expect(await link('a', 'shop-1')).toEqual({ ok: true })
  expect(await outcomeOf('a')).toMatchObject({ state: 'unknown', reason: 'nothing-delivered' })
  // the issue has no run, so nobody could open its page before
  expect(
    await invoke('outcomes.read', desktop(), {
      projectKey: PROJECT,
      view: 'issue',
      issueKey: 'linear:SHOP-1'
    })
  ).toMatchObject({ issue: { key: 'linear:SHOP-1' } })

  deliver('SHOP-1')
  expect(await outcomeOf('a')).toEqual({
    state: 'confirmed',
    from: 'issue',
    reason: 'stayed-fixed'
  })

  await link('a', null)
  expect(await outcomeOf('a')).toMatchObject({ state: 'unknown', reason: 'issue_not_linked' })
})

it('gives no loop the credit for an issue that others worked on too', async () => {
  host.add('a')
  host.add('b')
  delivery.commit('SHOP-2', { runId: 'run-2' })
  await delivery.sync()
  addIssue('SHOP-1')
  await act({ action: 'read-now' })
  await link('a', 'SHOP-1')
  deliver('SHOP-1')
  expect(await outcomeOf('a')).toMatchObject({ state: 'confirmed' })

  await link('b', 'SHOP-1')
  expect(await outcomeOf('a')).toMatchObject({ state: 'unknown', reason: 'issue_shared' })
  expect(await outcomeOf('b')).toMatchObject({ state: 'unknown', reason: 'issue_shared' })
  await link('b', 'SHOP-2')
  expect(await outcomeOf('b')).toMatchObject({ state: 'unknown', reason: 'issue_shared' })
})

it('gives no loop the credit for an issue whose pull request a chat opened', async () => {
  host.add('a')
  delivery.pullRequest(7, { state: 'open' })
  addIssue('SHOP-1')
  await act({ action: 'read-now' })
  await link('a', 'SHOP-1')
  deliver('SHOP-1')
  const { db, project } = delivery
  const chats = new WorkEvidenceStore(db, project)
  chats.save(WORK_EVIDENCE_FIXTURES.openedPullRequest, 'r1', Date.now())
  expect(await outcomeOf('a')).toMatchObject({ state: 'confirmed' })

  linkPullRequest()
  expect(await outcomeOf('a')).toMatchObject({ state: 'unknown', reason: 'issue_shared' })
  chats.forget('all')
  expect(await outcomeOf('a')).not.toMatchObject({ reason: 'issue_shared' })
})

it('counts a linked loop, and what it cost, as an attempt at the task of its issue', async () => {
  host.add('a')
  host.add('replayed', { purpose: 'replay' })
  delivery.pullRequest(7, { state: 'open' })
  addIssue('SHOP-1')
  await act({ action: 'read-now' })
  const { db, project } = delivery
  const chat = WORK_EVIDENCE_FIXTURES.openedPullRequest
  new WorkEvidenceStore(db, project).save(chat, 'r1', Date.now())
  linkPullRequest()
  const work = () => {
    const { tasks, report } = readWork(db, project)
    return { task: tasks[0], count: tasks.length, ...report.work }
  }
  const alone = { state: 'verified', firstPass: true, interventions: 0 }
  expect(work()).toMatchObject({
    count: 1,
    task: alone,
    cost: { totals: [{ currency: 'USD', micros: '1000000' }], quality: 'reported' }
  })

  await link('replayed', 'SHOP-1')
  expect(work().task).toMatchObject(alone)
  await link('a', 'SHOP-1')
  const shared = { state: 'verified', firstPass: false, interventions: null }
  expect(work()).toMatchObject({
    count: 1,
    task: { ...shared, attempts: [{}, { id: 'loop:a', end: 'completed' }] },
    attempts: { total: 2, verified: 1, unknown: 1 },
    cost: { totals: [{ currency: 'USD', micros: '3000000' }], quality: 'reported', unpriced: 0 }
  })

  // Its record is gone, but not that it worked on the issue.
  host.records.delete('a')
  await act({ action: 'read-now' })
  expect(work()).toMatchObject({
    count: 1,
    task: shared,
    cost: { totals: [{ micros: '1000000' }], quality: 'partial', unpriced: 1 },
    perVerified: { state: 'provisional', missingCharges: 1 }
  })
})

it('gives no loop the credit for an issue that a deleted loop worked on too', async () => {
  host.add('a')
  host.add('b')
  addIssue('SHOP-1')
  await act({ action: 'read-now' })
  await link('a', 'SHOP-1')
  await link('b', 'SHOP-1')
  deliver('SHOP-1')
  host.records.delete('b')
  await act({ action: 'read-now' })
  expect(await outcomeOf('b')).toBeUndefined()
  expect(await outcomeOf('a')).toMatchObject({ state: 'unknown', reason: 'issue_shared' })
  expect(await link('b', null)).toMatchObject({ problem: 'loop_unknown' })
})

it('counts a late regression against its loop once, and only if it began within the window', async () => {
  for (const [loop, issue] of [
    ['a', 'SHOP-1'],
    ['b', 'SHOP-2']
  ]) {
    host.add(loop)
    addIssue(issue)
  }
  await act({ action: 'read-now' })
  await link('a', 'SHOP-1')
  await link('b', 'SHOP-2')
  const delivered = Date.now()
  deliver('SHOP-1')
  vi.setSystemTime(delivered)
  deliver('SHOP-2')
  expect((await list()).counts.outcomes).toMatchObject({ confirmed: 2, failed: 0 })

  delivery.clock = Date.now() + 30 * DAY
  vi.setSystemTime(delivery.clock)
  delivery.say('SHOP-1', 'regression', 'found', delivered + 2 * DAY)
  delivery.say('SHOP-2', 'regression')
  const failed = { state: 'failed', from: 'issue', reason: 'regression' }
  expect(await outcomeOf('a')).toEqual(failed)
  expect(await outcomeOf('b')).toMatchObject({ state: 'confirmed' })
  // it stands, but the loop's page must not look as if nothing came after it
  expect([await later('a'), await later('b')]).toEqual([false, true])

  // reading the loop again, or hearing of it twice, adds nothing
  host.add('a', { revision: 'r2' })
  await act({ action: 'read-now' })
  delivery.passDays(1)
  delivery.say('SHOP-1', 'regression', 'found', delivered + 3 * DAY)
  expect(await list()).toMatchObject({
    counts: { loops: 2, outcomes: { confirmed: 1, failed: 1, pending: 0, unknown: 0 } }
  })
})

it('gives no credit for something delivered before the loop started', async () => {
  addIssue('SHOP-1')
  deliver('SHOP-1')
  host.add('late', { startedAt: Date.now(), endedAt: Date.now() + 1000 })
  await act({ action: 'read-now' })
  await link('late', 'SHOP-1')
  expect(await outcomeOf('late')).toMatchObject({
    state: 'unknown',
    reason: 'delivered_before_loop'
  })
})

it('blames no loop for what went wrong with an earlier delivery that it put right', async () => {
  addIssue('SHOP-1')
  const start = Date.now()
  const sayOn = (day: number, fact: string) => {
    delivery.clock = start + day * DAY
    delivery.say('SHOP-1', fact)
  }
  sayOn(0, 'delivered')
  sayOn(1, 'reverted')
  sayOn(3, 'delivered')
  vi.setSystemTime(delivery.clock)
  host.add('repair', { startedAt: start + 2 * DAY, endedAt: start + 3 * DAY })
  await act({ action: 'read-now' })
  await link('repair', 'SHOP-1')
  expect(await outcomeOf('repair')).toMatchObject({
    state: 'unknown',
    reason: 'delivered_before_loop'
  })
})

it('blames no loop for an issue that had failed before the loop started', async () => {
  addIssue('SHOP-1')
  delivery.clock = Date.now()
  delivery.pullRequest(4, { state: 'closed', headRefName: 'SHOP-1-fix' })
  const later = Date.now() + 60_000
  vi.setSystemTime(later + 60_000)
  host.add('late', { startedAt: later, endedAt: later + 1000 })
  await act({ action: 'read-now' })
  await link('late', 'linear:SHOP-1')
  expect(await outcomeOf('late')).toMatchObject({ state: 'unknown', reason: 'failed_before_loop' })

  delivery.clock = Date.now()
  delivery.pullRequest(5, { state: 'closed', headRefName: 'SHOP-1-again' })
  expect(await outcomeOf('late')).toMatchObject({ state: 'failed', reason: 'closed-unmerged' })
})

it('takes no outcome for a replay, or for an open loop that can’t be read any more', async () => {
  host.add('replayed', { purpose: 'replay' })
  host.add('open', { state: 'open', outcome: null, endedAt: null })
  addIssue('SHOP-1')
  await act({ action: 'read-now' })
  await link('replayed', 'SHOP-1')
  deliver('SHOP-1')
  expect(await outcomeOf('replayed')).toMatchObject({ state: 'unknown', reason: 'loop_not_live' })
  expect(await outcomeOf('open')).toMatchObject({ state: 'pending', reason: 'loop_open' })

  host.add('open', { revision: 'r2' })
  host.unreadable.add('open')
  await act({ action: 'read-now' })
  expect(await outcomeOf('open')).toMatchObject({ state: 'unknown', reason: 'loop_unreadable' })
})

it('shows that a loop ended as soon as a person refreshes', async () => {
  host.add('a', { state: 'open', outcome: null })
  await act({ action: 'read-now' })
  host.add('a', { revision: 'r2' })
  await act({ action: 'read-now' })
  expect((await list()).loops).toMatchObject([{ ended: 'verified' }])
})

it('shows the stored loops, and what is wrong, when the permission is gone', async () => {
  host.add('a')
  await act({ action: 'read-now' })
  const { history } = await list()
  host.failure = 'scope_denied'
  await act({ action: 'read-now' })
  expect(await list()).toMatchObject({
    counts: { loops: 1 },
    history: { completeAt: history.completeAt, problem: 'scope_denied' }
  })
})

it('gives a paired device only counts, and lets no one but the person at the computer link', async () => {
  const paired = contextAs({ kind: 'paired' })
  const counts = () => invoke('loops.read', paired, { projectKey: PROJECT, view: 'list' })
  host.add('a')
  host.failure = 'scope_denied'
  await act({ action: 'read-now' })
  // no loops because none could be read isn't the same as none
  expect(await counts()).toMatchObject({
    counts: { loops: 0 },
    history: { completeAt: null, problem: 'scope_denied' }
  })
  host.failure = null
  await act({ action: 'read-now' })
  expect(await counts()).toEqual({
    counts: { loops: 1, outcomes: { confirmed: 0, failed: 0, pending: 0, unknown: 1 } },
    history: {
      completeAt: Date.now(),
      problem: null,
      isPartial: false,
      waiting: 0,
      gaps: [],
      unreadable: 0
    }
  })
  await expect(
    invoke('loops.read', paired, { projectKey: PROJECT, view: 'loop', loopId: 'a' })
  ).rejects.toThrow('scope_denied')
  await expect(link('a', 'SHOP-1', paired)).rejects.toThrow('scope_denied')
  const agent = contextAs({ kind: 'desktop', source: 'agent' })
  await expect(link('a', 'SHOP-1', agent)).rejects.toThrow('scope_denied')
})

it('deletes the loops with the stored runs, and reads them again once observation resumes', async () => {
  host.add('a')
  await act({ action: 'read-now' })
  const change = (action: string) =>
    invoke('panel.action', desktop(), { projectKey: PROJECT, action })
  await change('delete')
  await act({ action: 'read-now' })
  expect((await list()).loops).toEqual([])
  await change('resume')
  await act({ action: 'read-now' })
  expect((await list()).loops).toHaveLength(1)
})

it('says why a loop or an issue can’t be used', async () => {
  host.add('a')
  await act({ action: 'read-now' })
  expect(await link('gone', 'SHOP-1')).toMatchObject({ problem: 'loop_unknown' })
  addIssue('SHOP-1')
  delivery.ledger.write(() =>
    delivery.ledger.addIssue({ namespace: 'issues', id: 'SHOP-1', uid: null }, Date.now())
  )
  expect(await link('a', 'SHOP-1')).toMatchObject({ problem: 'issue_ambiguous' })
  expect(await outcomeOf('a')).toMatchObject({ reason: 'issue_not_linked' })
})

const RECOMMEND_CONDITIONS = {
  objective: 'complete',
  agent: 'claude',
  model: 'model-a',
  judge: null,
  taskClass: 'bug-fix',
  risk: 'low'
}

const sessionPolicyOf = (sessionPolicy: string) => ({
  preset: 'until-done',
  sessionPolicy,
  handoff: null,
  advice: null,
  pacing: 'on-idle',
  asksBeforeNext: false,
  checkpointRecovery: null,
  limits: ['iterations'],
  agents: null,
  race: null,
  asksBeforeReset: false,
  edited: false
})

const recommendationList = z.object({
  recommendations: z.array(
    z.object({
      policyDigest: z.string(),
      isActive: z.boolean(),
      adoption: z.string(),
      isIntact: z.boolean(),
      invalidReasons: z.array(z.object({ code: z.string() }))
    })
  )
})

const FEATURE_CONDITIONS = { ...RECOMMEND_CONDITIONS, taskClass: 'feature' }

it('recommends per cohort, spends nothing, and withdrawal or choice never cross cohorts', async () => {
  // Listing pages are counted apart from per-loop detail reads: an unchanged
  // revision still lists, but must not be fetched again.
  let pagesListed = 0
  host.onPage = () => {
    pagesListed += 1
  }
  const seeded: { name: string; issue: string; failed: boolean }[] = []
  for (const [name, policy, failed, taskClass] of [
    ...Array.from(
      { length: 20 },
      (_, index) => [`fresh-${index}`, 'fresh', false, 'bug-fix'] as const
    ),
    ...Array.from(
      { length: 20 },
      (_, index) => [`same-${index}`, 'continue', true, 'bug-fix'] as const
    ),
    ...Array.from(
      { length: 20 },
      (_, index) => [`feat-fresh-${index}`, 'fresh', false, 'feature'] as const
    ),
    ...Array.from(
      { length: 20 },
      (_, index) => [`feat-same-${index}`, 'continue', true, 'feature'] as const
    )
  ]) {
    host.add(name, { policy: sessionPolicyOf(policy) })
    const issue = `SHOP-${name}`
    const issueKey = addIssue(issue)
    // Each issue is its own recorded family, so independence is proved, not assumed.
    expect(
      recordTaskFamily(delivery.db, PROJECT, [issueKey], { kind: 'user', id: 'owner' }, Date.now())
    ).toMatchObject({ ok: true })
    delivery.say(issue, 'task-class', taskClass)
    delivery.say(issue, 'risk', 'low')
    seeded.push({ name, issue, failed })
  }
  await act({ action: 'read-now' })
  for (const { name, issue } of seeded) {
    expect(await link(name, issue)).toEqual({ ok: true })
  }
  for (const { issue, failed } of seeded) {
    const deliveredAt = Date.now()
    deliver(issue)
    if (failed) {
      delivery.clock = Date.now() + 30 * DAY
      vi.setSystemTime(delivery.clock)
      delivery.say(issue, 'regression', 'found', deliveredAt + 2 * DAY)
    }
  }
  expect((await list()).counts.outcomes).toMatchObject({ confirmed: 40, failed: 40 })

  // Deliveries advanced the fake clock by months, so the first read is stale by the
  // freshness gate. Read again now that every outcome is in, before asking.
  await act({ action: 'read-now' })

  const readsBefore = host.reads.length
  const pagesBeforeRecommend = pagesListed
  const recommend = (conditions: typeof RECOMMEND_CONDITIONS, context = desktop()) =>
    invoke('loops.act', context, {
      projectKey: PROJECT,
      action: 'recommend-policy',
      conditions
    })
  const refusedWith = z.object({
    ok: z.literal(false),
    reasons: z.array(z.object({ code: z.string() }))
  })
  const qualified = z.object({
    ok: z.literal(true),
    recommendation: z.object({
      policyDigest: z.string(),
      isActive: z.literal(false),
      adoption: z.literal('none'),
      binding: z.object({ kind: z.literal('unsupported'), executable: z.literal(false) }),
      evidence: z.object({ confirmed: z.number(), failed: z.number() })
    })
  })
  const bugRaw: unknown = await recommend(RECOMMEND_CONDITIONS)
  const featureRaw: unknown = await recommend(FEATURE_CONDITIONS)
  const codesBounded = (raw: unknown): string[] =>
    z
      .object({ reasons: z.array(z.object({ code: z.string() })).optional() })
      .parse(raw)
      .reasons?.map(({ code }) => code) ?? []
  expect(codesBounded(bugRaw), 'bug-fix recommendation refused').toEqual([])
  expect(codesBounded(featureRaw), 'feature recommendation refused').toEqual([])
  const bug = qualified.parse(bugRaw)
  const feature = qualified.parse(featureRaw)
  // The same setup in two cohorts: one policy, two independent hypotheses.
  expect(bug.recommendation.policyDigest).toBe(feature.recommendation.policyDigest)
  expect(bug.recommendation.evidence).toMatchObject({ confirmed: 20, failed: 0 })
  // Asking spent nothing: neither a listing nor a detail read, and no trial was started.
  expect(host.reads).toHaveLength(readsBefore)
  expect(pagesListed).toBe(pagesBeforeRecommend)

  const listed = async () =>
    recommendationList.parse(
      await invoke('loops.read', desktop(), { projectKey: PROJECT, view: 'list' })
    )
  const listedRecs = async () => (await listed()).recommendations
  expect(await listedRecs()).toHaveLength(2)
  expect((await listedRecs()).every(({ isIntact }) => isIntact)).toBe(true)

  // A finished read older than the freshness bound no longer bounds either cohort,
  // however successful it was when it ran.
  const stored = new StoredLoops(delivery.db, PROJECT)
  const staleCheckedAt = Date.now() - 11 * 60_000
  stored.saveSync({
    checkedAt: staleCheckedAt,
    completeAt: staleCheckedAt,
    isPartial: false,
    waiting: 0,
    gaps: [],
    problem: null
  })
  const readsBeforeStale = host.reads.length
  const pagesBeforeStale = pagesListed
  const stale = refusedWith.parse(await recommend(RECOMMEND_CONDITIONS))
  expect(stale.reasons.map(({ code }) => code)).toContain('loop_history_incomplete')
  // Even refusing spent nothing.
  expect(host.reads).toHaveLength(readsBeforeStale)
  expect(pagesListed).toBe(pagesBeforeStale)
  expect((await listedRecs()).every(({ isIntact }) => !isIntact)).toBe(true)
  // Recover by an actual completed read, not by rewriting the sync stamp. The
  // recovery really advances listing, and needs no detail fetch because every
  // revision is unchanged. Later comparisons start from this new baseline.
  await act({ action: 'read-now' })
  expect(pagesListed).toBeGreaterThan(pagesBeforeStale)
  expect(host.reads).toHaveLength(readsBeforeStale)
  const readsAfterRecovery = host.reads.length
  const pagesAfterRecovery = pagesListed
  expect((await listedRecs()).every(({ isIntact }) => isIntact)).toBe(true)

  // With the project grant withdrawn, the worker denies the scope before the handler
  // runs: no reason object, no write, and the stored hypotheses are untouched.
  await expect(recommend(RECOMMEND_CONDITIONS, contextAs({ kind: 'desktop' }, []))).rejects.toThrow(
    'scope_denied'
  )
  expect(host.reads).toHaveLength(readsAfterRecovery)
  expect(pagesListed).toBe(pagesAfterRecovery)
  expect(await listedRecs()).toHaveLength(2)

  // A choice must name a setup this cohort actually ran.
  const foreign = refusedWith.parse(
    await act({
      action: 'set-policy-choice',
      policyDigest: 'f'.repeat(64),
      conditions: RECOMMEND_CONDITIONS
    })
  )
  expect(foreign.reasons.map(({ code }) => code)).toContain('loop_policy_unknown')
  expect(
    await act({
      action: 'set-policy-choice',
      policyDigest: feature.recommendation.policyDigest,
      conditions: FEATURE_CONDITIONS
    })
  ).toEqual({ ok: true })
  expect(
    await act({
      action: 'set-policy-choice',
      policyDigest: null,
      conditions: FEATURE_CONDITIONS
    })
  ).toEqual({ ok: true })

  await act({
    action: 'withdraw-policy',
    policyDigest: bug.recommendation.policyDigest,
    conditions: RECOMMEND_CONDITIONS
  })
  // Withdrawal erases only that cohort's hypothesis; the other cohort stands.
  const remaining = await listedRecs()
  expect(remaining).toHaveLength(1)
  expect(remaining[0]).toMatchObject({
    policyDigest: feature.recommendation.policyDigest,
    isIntact: true
  })
  const refused = refusedWith.parse(await recommend(RECOMMEND_CONDITIONS))
  expect(refused.reasons.map(({ code }) => code)).toContain('loop_policy_withdrawn')
  // The refusal stored nothing: the feature hypothesis is still the only card.
  expect(await listedRecs()).toHaveLength(1)
  expect(qualified.parse(await recommend(FEATURE_CONDITIONS)).ok).toBe(true)
  // None of the choice, clear, withdraw or re-recommend operations listed or read.
  expect(host.reads).toHaveLength(readsAfterRecovery)
  expect(pagesListed).toBe(pagesAfterRecovery)
})

it('refuses a recommendation until the history was read to its end, and only the owner may ask', async () => {
  host.add('a')
  const refused = z
    .object({ ok: z.literal(false), reasons: z.array(z.object({ code: z.string() })) })
    .parse(
      await act({
        action: 'recommend-policy',
        conditions: RECOMMEND_CONDITIONS
      })
    )
  expect(refused.reasons.map(({ code }) => code)).toContain('loop_history_incomplete')
  const pairedList: unknown = await invoke('loops.read', contextAs({ kind: 'paired' }), {
    projectKey: PROJECT,
    view: 'list'
  })
  // A paired device gets counts only: no recommendation details reach it.
  expect('recommendations' in Object(pairedList)).toBe(false)
  const ask = (context: ReturnType<typeof desktop>, action: object) =>
    invoke('loops.act', context, { projectKey: PROJECT, ...action })
  const recommendAction = { action: 'recommend-policy', conditions: RECOMMEND_CONDITIONS }
  await expect(ask(contextAs({ kind: 'paired' }), recommendAction)).rejects.toThrow('scope_denied')
  await expect(
    ask(contextAs({ kind: 'desktop', source: 'agent' }), recommendAction)
  ).rejects.toThrow('scope_denied')
  const withdrawAction = {
    action: 'withdraw-policy',
    policyDigest: 'f'.repeat(64),
    conditions: RECOMMEND_CONDITIONS
  }
  await expect(ask(contextAs({ kind: 'paired' }), withdrawAction)).rejects.toThrow('scope_denied')
  await expect(
    ask(contextAs({ kind: 'desktop', source: 'agent' }), withdrawAction)
  ).rejects.toThrow('scope_denied')
  const choiceAction = {
    action: 'set-policy-choice',
    policyDigest: 'f'.repeat(64),
    conditions: RECOMMEND_CONDITIONS
  }
  await expect(ask(contextAs({ kind: 'paired' }), choiceAction)).rejects.toThrow('scope_denied')
  await expect(ask(contextAs({ kind: 'desktop', source: 'agent' }), choiceAction)).rejects.toThrow(
    'scope_denied'
  )
})
