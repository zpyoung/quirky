import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Actor } from '../evidence/evidence-records'
import type { CallFault } from '../experiments/scripted-trials.fixture'
import { EvaluationRecords, type StateKey } from '../records/evaluation-records'
import { RECORDS_SCHEMA } from '../records/records-schema'
import { EvaluationsDb } from '../store/evaluations-db'
import { checkDeployment } from './deployment-check'
import { COHORT, deployment, sha, START, WINDOW } from './deployment-fixtures'
import {
  advancePhase,
  createDeployment,
  recordDecision,
  stopDeployment
} from './deployment-service'
import { ScriptedOwner } from './scripted-owner.fixture'
import { ScriptedReviewer } from './scripted-reviewer.fixture'
import {
  adjudicateShadowReview,
  advanceShadowReviews,
  offerShadowReview,
  shadowSummary
} from './shadow-runner'
import { readDeployment } from './stored-deployment'

const DAY = 86_400_000
const HOUR = 3_600_000
const LIMITS = { costMicros: 600_000, activeMs: HOUR }
const FAULTS: CallFault[] = ['lose-request', 'lose-answer', 'hang-before', 'hang-after']
const person: Actor = { kind: 'user', id: 'owner' }

let db: EvaluationsDb
let records: EvaluationRecords
let owner: ScriptedOwner
let reviewer: ScriptedReviewer
let key: StateKey

const clock = { now: () => owner.now }

/** A deployment in its shadow phase, on a new database. */
async function open() {
  db = new EvaluationsDb(null)
  db.db.exec(RECORDS_SCHEMA)
  records = new EvaluationRecords(db)
  owner = new ScriptedOwner()
  reviewer = new ScriptedReviewer(owner)
  const created = createDeployment(
    records,
    {
      projectKey: COHORT.projectKey,
      operationId: 'create',
      draft: { ...deployment, shadow: 'required' }
    },
    deployment.createdBy,
    START
  )
  if (!created.ok) {
    throw new Error('not_created')
  }
  ;({ key } = created)
  const actors: [Actor, 'owner' | 'review'][] = [
    [person, 'owner'],
    [{ kind: 'agent', id: 'review-session' }, 'review']
  ]
  for (const [actor, kind] of actors) {
    const decided = recordDecision(
      records,
      key,
      {
        operationId: kind,
        expectedRevision: readDeployment(records, key).revision,
        kind,
        phase: 'shadow',
        decision: 'approved',
        subjectDigest: created.digest,
        expiresAt: START + WINDOW,
        decidedAt: START
      },
      actor,
      START
    )
    expect(decided.ok).toBe(true)
  }
  const by = { operationId: 'shadow', expectedRevision: readDeployment(records, key).revision }
  const started = await advancePhase(
    records,
    { owner, outcomes: owner.outcomeSource },
    key,
    by,
    { type: 'start-shadow' },
    clock
  )
  expect(started.ok).toBe(true)
}

beforeEach(open)
afterEach(() => db.close())

const offer = (character = 'a', limits = LIMITS) =>
  offerShadowReview(
    records,
    reviewer,
    key,
    {
      review: { inputDigest: sha(character), snapshotDigest: sha('e'), cohort: COHORT },
      live: {
        status: 'complete',
        verdict: 'pass',
        inputDigest: sha(character),
        findingKeys: ['live-finding']
      },
      limits
    },
    owner.now
  )
const codesOf = (result: { ok: boolean; reasons: { code: string }[] }) =>
  result.ok ? [] : result.reasons.map(({ code }) => code)
const step = async (ms = 0): Promise<unknown> => {
  owner.now += ms
  return Promise.race([
    advanceShadowReviews(records, reviewer, key, clock),
    new Promise((resolve) => {
      setImmediate(resolve)
    })
  ])
}
const statuses = () => records.sends(key).map(({ status }) => status)
const operations = () =>
  Object.values(readDeployment(records, key).shadow.budget.operations).map(({ state }) => state)

it('reviews one input once, without telling the reviewer what the live review said', async () => {
  expect(offer().ok).toBe(true)
  expect(codesOf(offer())).toEqual(['already_admitted'])
  await step()
  await step(60_000)
  expect(reviewer.starts).toHaveLength(1)
  expect(JSON.stringify(reviewer.starts)).not.toContain('live-finding')
  expect(shadowSummary(records, key)).toMatchObject({
    counts: { agree: 1, incomplete: 0 },
    incrementalCostMicros: 250
  })
  expect(statuses()).toEqual(['closed'])
})

it.each(FAULTS)('launches and charges once after %s in any single call', async (fault) => {
  for (let broken = 1; broken <= 4; broken += 1) {
    db.close()
    await open()
    reviewer.faultOf = (_, index) => (index === broken ? fault : null)
    offer()
    for (let index = 0; index < 8; index += 1) {
      records = new EvaluationRecords(db)
      await step(60_000)
    }
    expect(reviewer.runs.size).toBe(1)
    expect(shadowSummary(records, key)).toMatchObject({
      counts: { agree: 1 },
      incrementalCostMicros: 250
    })
    expect(statuses()).toEqual(['closed'])
  }
})

it('never holds more than the cap, whatever order reviews are offered in', async () => {
  expect(offer('a').ok).toBe(true)
  expect(codesOf(offer('b'))).toEqual(['budget_refused'])
  await step()
  await step(60_000)
  // the first one cost less than it held, so there is room again
  expect(offer('b').ok).toBe(true)
  reviewer.enforcesLimits = false
  expect(codesOf(offer('c', { costMicros: 1, activeMs: 1 }))).toEqual(['bounds_not_enforced'])
})

it('cancels what was stored but never sent, and gives its money back', async () => {
  offer()
  stopDeployment(records, key, 'stop', person, owner.now)
  await step()
  expect(reviewer.starts).toEqual([])
  expect(operations()).toEqual(['released'])
  expect(statuses()).toEqual(['closed'])
  expect(codesOf(offer('b'))).toEqual(['shadow_not_running'])
})

it('stops a running review when the deployment is cancelled, and still charges it', async () => {
  reviewer.durationMs = HOUR
  offer()
  await step()
  await step(60_000)
  expect(reviewer.working()).toBe(1)
  stopDeployment(records, key, 'stop', person, owner.now)
  const check = () => {
    owner.now += 60_000
    return checkDeployment(records, { owner, outcomes: owner.outcomeSource, reviewer }, key, clock)
  }
  await check()
  expect(reviewer.working()).toBe(0)
  await check()
  expect(await check()).toMatchObject({ isOpen: false })
  expect(operations()).toEqual(['settled'])
  expect(statuses()).toEqual(['closed'])
})

it('stops a review whose launch answer was lost before the cancellation', async () => {
  reviewer.durationMs = HOUR
  reviewer.faultOf = (call) => (call === 'start' ? 'lose-answer' : null)
  offer()
  await step()
  stopDeployment(records, key, 'stop', person, owner.now)
  await step(60_000)
  await step(60_000)
  await step(60_000)
  expect(reviewer.starts).toHaveLength(1)
  expect(reviewer.working()).toBe(0)
  expect(statuses()).toEqual(['closed'])
})

it('proves that a cancelled launch never happened before it gives the money back', async () => {
  let isLost = true
  reviewer.faultOf = (call) => (call === 'start' && isLost ? 'lose-request' : null)
  offer()
  await step()
  isLost = false
  stopDeployment(records, key, 'stop', person, owner.now)
  await step(60_000)
  // the lost request could still arrive
  expect(operations()).toEqual(['dispatched'])
  await step(HOUR)
  expect(reviewer.runs.size).toBe(0)
  expect(operations()).toEqual(['released'])
})

it('keeps the money of an unmeasured review, until its cost is known', async () => {
  reviewer.costMicros = null
  offer()
  await step()
  await step(60_000)
  expect(shadowSummary(records, key)).toMatchObject({
    counts: { agree: 1 },
    incrementalCostMicros: null
  })
  expect(codesOf(offer('b'))).toEqual(['budget_refused'])
  reviewer.costMicros = 250
  await step(HOUR)
  expect(shadowSummary(records, key).incrementalCostMicros).toBe(250)

  reviewer.costMicros = null
  offer('b')
  await step()
  for (let index = 0; index < 5; index += 1) {
    await step(DAY)
  }
  expect(statuses()).toEqual(['closed', 'closed'])
  expect(shadowSummary(records, key).incrementalCostMicros).toBeNull()
  expect(codesOf(offer('c'))).toEqual(['budget_refused'])
})

it('goes on neither after the approval expired nor after a rejection', async () => {
  const check = () =>
    checkDeployment(records, { owner, outcomes: owner.outcomeSource, reviewer }, key, clock)
  expect(offer().ok).toBe(true)
  owner.now = START + WINDOW
  expect(codesOf(offer('b'))).toContain('approval_expired')
  owner.isDown = true
  await check()
  expect(reviewer.starts).toEqual([])
  owner.isDown = false
  await check()
  expect(readDeployment(records, key).lifecycle.phase).toBe('cancelled')

  db.close()
  await open()
  const rejected = recordDecision(
    records,
    key,
    {
      operationId: 'reject',
      expectedRevision: readDeployment(records, key).revision,
      kind: 'owner',
      phase: 'shadow',
      decision: 'rejected',
      subjectDigest: records.state(key)?.documentDigest ?? '',
      expiresAt: START + WINDOW,
      decidedAt: START
    },
    person,
    START
  )
  expect(rejected.ok).toBe(true)
  expect(readDeployment(records, key).lifecycle.phase).toBe('cancelled')
  expect(codesOf(offer())).toContain('shadow_not_running')
})

it('holds the bound while the cost is only an estimate that may still change', async () => {
  reviewer.quality = 'estimated'
  offer()
  await step()
  await step(60_000)
  expect(statuses()).toEqual(['running'])
  expect(shadowSummary(records, key).incrementalCostMicros).toBeNull()
  expect(codesOf(offer('b'))).toEqual(['budget_refused'])
  reviewer.costMicros = 90_000
  reviewer.quality = 'reported'
  await step(HOUR)
  expect(shadowSummary(records, key).incrementalCostMicros).toBe(90_000)
  expect(statuses()).toEqual(['closed'])
})

it('charges once when the result comes later and the reported cost has changed since', async () => {
  let isReady = false
  reviewer.faultOf = (call) => (call === 'result' && !isReady ? 'lose-answer' : null)
  offer()
  await step()
  await step(60_000)
  expect(shadowSummary(records, key)).toMatchObject({
    counts: { incomplete: 1 },
    incrementalCostMicros: 250
  })
  reviewer.costMicros = 100
  isReady = true
  await step(HOUR)
  expect(shadowSummary(records, key)).toMatchObject({
    counts: { agree: 1 },
    incrementalCostMicros: 250
  })
  expect(statuses()).toEqual(['closed'])
})

it('lets somebody other than an author settle a disagreement, once', async () => {
  reviewer.verdict = 'block'
  offer()
  const { reviewId: early } = readDeployment(records, key).shadow.reviews[0]
  const tooEarly = adjudicateShadowReview(
    records,
    key,
    { reviewId: early, favours: 'live', evidenceIds: ['report-1'] },
    person,
    owner.now
  )
  expect(codesOf(tooEarly)).toEqual(['nothing_to_settle'])
  await step()
  await step(60_000)
  const [{ reviewId }] = shadowSummary(records, key).disagreements
  const judge = (
    actor: Actor,
    favours: 'live' | 'candidate' = 'candidate',
    evidenceIds = ['report-1']
  ) => adjudicateShadowReview(records, key, { reviewId, favours, evidenceIds }, actor, owner.now)
  expect(codesOf(judge(deployment.authors[0]))).toEqual(['adjudicator_is_author'])
  expect(codesOf(judge(person, 'candidate', []))).toEqual(['evidence_missing'])
  expect(judge(person)).toMatchObject({ ok: true })
  expect(judge(person)).toMatchObject({ ok: true, replayed: true })
  expect(codesOf(judge(person, 'live'))).toEqual(['already_adjudicated'])
  expect(shadowSummary(records, key).disagreements).toMatchObject([
    { agreement: 'candidate-only-blocks', favours: 'candidate' }
  ])
})
