import { afterEach, beforeEach, expect, it } from 'vitest'
import { shortlistFreezeDigest, type SearchObjective } from '../evidence/search-objective'
import { fixtureCases } from '../experiments/experiment-fixtures'
import { advanceProposal } from './proposal-advance'
import { COHORT, objectiveDraft, shortlistOf } from './proposal-fixtures'
import { proposalDetail } from './proposal-views'
import { ScriptedWork } from './scripted-work.fixture'
import { accepted, codesOf, planFor, StoredProposals } from './stored-proposals.fixture'

const MINUTE = 60_000

let store: StoredProposals
let work: ScriptedWork
beforeEach(() => {
  store = new StoredProposals()
  work = new ScriptedWork()
  store.clock = work
})
afterEach(() => store.db.close())

const wait = async (ms = MINUTE) => {
  work.now += ms
  const clock = { now: () => work.now, deadline: Infinity }
  return advanceProposal(store.records, store.key, work, clock)
}
const end = async (reference: string, chargedMicros: number | null) => {
  await wait()
  work.end(reference, chargedMicros)
  await wait()
}
const authorize = (budgetMicros: number) => store.decide({ type: 'authorize', budgetMicros })
const queue = (plan: unknown) => store.apply({ type: 'queue', plan })
const launch = () => store.apply({ type: 'launch' })

const searchDraft = (limits: Partial<SearchObjective['limits']> = {}) =>
  objectiveDraft({
    limits: { costMicros: 300, activeMs: 1_000, attempts: 5, deadlineAt: 10_000_000, ...limits }
  })
function inReview(draft?: unknown) {
  accepted(draft === undefined ? store.draft() : store.draft({ draft }, { candidate: null }))
  accepted(store.apply({ type: 'submit' }))
}
/** Its search may spend 300 of the spend limit of 1,000. */
function searching(budgetMicros: number) {
  inReview(searchDraft())
  accepted(authorize(budgetMicros))
  accepted(queue(null))
  accepted(launch())
}
const freeze = (costMicros: number) => {
  const shortlist = shortlistOf(store.proposal)
  const shortlistDigest = shortlistFreezeDigest(shortlist)
  const plan = planFor('comparison', { shortlistDigest }, costMicros)
  return store.apply({ type: 'freeze-shortlist', shortlist, plan })
}

it('refuses a plan above the budget when it is queued, while more can still be authorized', () => {
  inReview()
  accepted(authorize(800))
  const plan = planFor('experiment-1', {}, 900)
  expect(codesOf(queue(plan))).toEqual(['limit_above_remaining'])
  accepted(authorize(900))
  accepted(queue(plan))
  expect(accepted(launch()).work).toMatchObject({ limitMicros: 900 })
})

it('takes back a queued plan when a person authorizes again', () => {
  store.queued()
  const [first] = store.proposal.links.planDigests
  accepted(authorize(500))
  expect(store.proposal).toMatchObject({
    status: 'authorized',
    authorization: { budgetMicros: 500 },
    links: { operationId: null, planDigests: [] }
  })
  accepted(queue(planFor('experiment-2')))
  expect(accepted(launch()).work?.planDigest).not.toBe(first)
})

it('refuses a budget that could never start the search', () => {
  inReview(searchDraft())
  expect(codesOf(authorize(299))).toEqual(['budget_below_limit'])
  accepted(authorize(300))
  accepted(queue(null))
  accepted(launch())
})

it('refuses a repeat that costs more than the spend limit leaves, or than was authorized', async () => {
  accepted(store.queued().apply({ type: 'launch' }))
  await wait()
  store.judge({ outcome: 'inconclusive' })
  await end('work-1', 400)
  const larger = (costMicros: number) =>
    planFor('experiment-2', { cases: fixtureCases(40, { cohort: COHORT }) }, costMicros)
  const retry = (costMicros: number) =>
    codesOf(store.apply({ type: 'retry', plan: larger(costMicros) }))
  expect(retry(602)).toEqual(['plan_above_spend_limit'])
  expect(retry(600)).toEqual([])
  expect(codesOf(authorize(599))).toEqual(['budget_below_limit'])
  accepted(authorize(600))
  accepted(queue(null))
  accepted(launch())
})

it('goes on after an unknown cost with new money, and charges the old limit in full', async () => {
  searching(800)
  await wait()
  expect(codesOf(authorize(700))).toEqual(['work_outstanding'])
  await end('work-1', null)
  expect(codesOf(freeze(300))).toEqual(['usage_unknown'])
  expect(codesOf(authorize(701))).toEqual(['budget_above_spend_limit'])
  accepted(authorize(700))
  expect(store.proposal.status).toBe('searching')
  expect(proposalDetail(store.records, store.key)?.spend).toMatchObject({
    authorizedMicros: 700,
    heldMicros: 300,
    hasUnknownCost: true
  })
  accepted(freeze(300))
})

it('counts what every earlier authorization spent when more is authorized', async () => {
  searching(300)
  await end('work-1', 250)
  expect(codesOf(freeze(300))).toEqual(['limit_above_remaining'])
  expect(codesOf(authorize(751))).toEqual(['budget_above_spend_limit'])
  accepted(authorize(400))
  accepted(freeze(400))
  await wait()
  store.judge({ outcome: 'inconclusive' })
  await end('work-2', 300)
  const { shortlistDigest } = store.proposal.links
  const cases = fixtureCases(40, { cohort: COHORT })
  const plan = planFor('comparison-2', { shortlistDigest, cases }, 400)
  accepted(store.apply({ type: 'retry', plan }))
  // 250 of the search and 300 of its comparison
  expect(store.proposal.earlierTrials).toMatchObject([{ chargedMicros: 550 }])
  expect(codesOf(authorize(451))).toEqual(['budget_above_spend_limit'])
  accepted(authorize(450))
})

it('retires a search that missed its deadline, so that it can be proposed with a new one', async () => {
  inReview(searchDraft({ deadlineAt: work.now + MINUTE }))
  accepted(authorize(300))
  accepted(queue(null))
  await wait(MINUTE - 1)
  expect(store.proposal.status).toBe('queued')
  await wait(1)
  expect(store.stored).toMatchObject({ isOpen: false, proposal: { status: 'stale' } })
  const next = { ...searchDraft(), id: 'proposal-2' }
  const change = objectiveDraft({ proposalId: 'proposal-2' }).change
  expect(store.draft({ draft: { ...next, change } }, { candidate: null })).toMatchObject({
    ok: true,
    kind: 'new'
  })
})
