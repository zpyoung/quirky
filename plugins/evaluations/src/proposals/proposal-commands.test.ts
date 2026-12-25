import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { shortlistFreezeDigest } from '../evidence/search-objective'
import { fixtureCases } from '../experiments/experiment-fixtures'
import { advanceProposal } from './proposal-advance'
import type { Person } from './proposal-commands'
import {
  ANALYST,
  COHORT,
  digest,
  draft,
  objectiveDraft,
  proposalFrom,
  shortlistOf
} from './proposal-fixtures'
import { saveProposal } from './proposal-store'
import { proposalDetail } from './proposal-views'
import { ScriptedWork } from './scripted-work.fixture'
import {
  accepted,
  AT_DESK,
  codesOf,
  NOW,
  planFor,
  PROJECT,
  StoredProposals
} from './stored-proposals.fixture'

let store: StoredProposals
beforeEach(() => {
  store = new StoredProposals()
})
afterEach(() => store.db.close())

const sends = () => store.records.sends(store.key)

describe('a request', () => {
  it('is applied once, and a repeat gets the answer it had then', () => {
    accepted(store.draft())
    const request = { operationId: 'submit-1', expectedRevision: store.stored.revision }
    const first = accepted(store.apply({ type: 'submit' }, request))
    accepted(store.decide({ type: 'authorize', budgetMicros: 800 }))
    const before = store.stored
    expect(store.apply({ type: 'submit' }, request)).toEqual({ ...first, replayed: true })
    expect(store.stored).toEqual(before)
    expect(codesOf(store.apply({ type: 'launch' }, request))).toEqual(['operation_conflict'])
  })

  it('is refused on an old revision, and may be sent again on the new one', () => {
    accepted(store.draft())
    const old = store.stored.revision
    accepted(store.draft({ draft: draft({ id: 'proposal-2' }) }, { origin: 'trace-analysis' }))
    const operationId = 'submit-1'
    expect(
      codesOf(store.apply({ type: 'submit' }, { operationId, expectedRevision: old }))
    ).toEqual(['state_changed'])
    expect(store.apply({ type: 'submit' }, { operationId })).toMatchObject({ ok: true })
  })

  it('saves the launch and its request for work together, or neither', () => {
    store.queued()
    const before = store.stored
    expect(() => store.apply({ type: 'launch' }, {}, {}, store.dyingRecords())).toThrow(
      'worker_died'
    )
    expect(store.stored).toEqual(before)
    expect(sends()).toEqual([])

    const { work } = accepted(store.apply({ type: 'launch' }))
    expect(store.proposal.status).toBe('testing')
    expect(sends()).toMatchObject([{ status: 'unknown', request: work }])
    expect(work).toMatchObject({
      operationId: store.proposal.links.operationId,
      planDigest: store.proposal.links.planDigests[0],
      limitMicros: 400
    })
  })

  it('hands out the work to send only once', () => {
    store.queued()
    const request = { operationId: 'launch-1', expectedRevision: store.stored.revision }
    expect(accepted(store.apply({ type: 'launch' }, request)).work).not.toBeNull()
    expect(accepted(store.apply({ type: 'launch' }, request)).work).toBeNull()
    expect(sends()).toHaveLength(1)
  })

  it('leaves every fact it was decided on in the history', () => {
    store.queued()
    accepted(store.apply({ type: 'launch' }))
    expect(store.lastEvent).toMatchObject({
      type: 'launch',
      searchAvailable: true,
      trialHolder: null,
      usage: { limitMicros: 400, remainingMicros: 800 }
    })
  })
})

describe('a decision of a person', () => {
  const inReview = () => {
    accepted(store.draft())
    accepted(store.apply({ type: 'submit' }))
  }

  it('needs somebody whom the host marked as a person', () => {
    inReview()
    const budget = { type: 'authorize', budgetMicros: 800 } as const
    // what plain JavaScript could pass
    const agents: unknown[] = [
      { ...AT_DESK, actor: ANALYST },
      { ...AT_DESK, via: 'tool' },
      ANALYST,
      null
    ]
    for (const agent of agents) {
      const decide: (person: unknown) => unknown = (person) =>
        Reflect.apply(store.decide, store, [budget, {}, person])
      expect(decide(agent)).toMatchObject({ ok: false, reasons: [{ code: 'person_required' }] })
    }
    expect(store.proposal.authorization).toBeNull()
  })

  it('cannot be asked for as an ordinary command, whoever is named as its actor', () => {
    inReview()
    const command: unknown = { type: 'authorize', budgetMicros: 800, actor: AT_DESK.actor }
    expect(() => Reflect.apply(store.apply, store, [command])).toThrow()
    // the other way round, a decision can't name its own actor or be another event
    const claim = { type: 'authorize', budgetMicros: 800, actor: AT_DESK.actor }
    for (const decision of [claim, { type: 'offer', verdictId: 'verdict-1' }]) {
      expect(Reflect.apply(store.decide, store, [decision])).toMatchObject({
        ok: false,
        reasons: [{ code: 'command_malformed' }]
      })
    }
    expect(store.proposal.authorization).toBeNull()
  })

  it('counts only for the content that was on screen', () => {
    inReview()
    expect(
      codesOf(store.decide({ type: 'authorize', budgetMicros: 800 }, { shownDigest: digest('0') }))
    ).toEqual(['shown_content_changed'])
  })

  it('keeps how the host knew it, and the time of the answer', () => {
    inReview()
    const byPhone: Person = { ...AT_DESK, via: 'owner-approval', decidedAt: NOW - 5 }
    const request = { operationId: 'decision-a' }
    accepted(store.decide({ type: 'authorize', budgetMicros: 800 }, request, byPhone))
    expect(store.proposal.authorization).toEqual({
      actor: AT_DESK.actor,
      budgetMicros: 800,
      at: NOW - 5
    })
    const receipts = store.db.db
      .prepare("SELECT document_json FROM evaluation_documents WHERE kind = 'proposal-receipt'")
      .all()
    expect(JSON.stringify(receipts)).toContain('owner-approval')
  })
})

describe('a plan', () => {
  it('is refused before it costs anything when no result of it could count', () => {
    accepted(store.draft())
    accepted(store.apply({ type: 'submit' }))
    accepted(store.decide({ type: 'authorize', budgetMicros: 800 }))
    const plan = planFor('experiment-1')
    const queue = (changes: Partial<typeof plan>) =>
      codesOf(store.apply({ type: 'queue', plan: { ...plan, ...changes } }))
    const { basis, metrics } = plan
    const otherCohort = { ...COHORT, risk: 'low' }
    expect(queue({ candidates: [plan.baseline], baseline: plan.candidates[0] })).toEqual([
      'parent_mismatch',
      'candidate_mismatch'
    ])
    expect(
      queue({
        basis: { ...basis, cohort: otherCohort },
        cases: fixtureCases(20, { cohort: otherCohort })
      })
    ).toEqual(['cohort_mismatch'])
    expect(queue({ basis: { ...basis, partition: 'development' } })).toEqual(['partition_mismatch'])
    expect(queue({ metrics: metrics.filter(({ role }) => role !== 'guardrail') })).toEqual([
      'protected_outcome_not_measured'
    ])
    expect(queue({ repetitions: 0 })).toEqual(['plan_malformed'])
    expect(queue({})).toEqual([])
  })
})

describe('the money of one authorization', () => {
  const clock = (work: ScriptedWork) => ({ now: () => work.now, deadline: Infinity })
  /** Its limit is 300, so 500 of 800 are left for the comparison and the holdout check. */
  const searching = async () => {
    const proposal = objectiveDraft({
      limits: { costMicros: 300, activeMs: 1_000, attempts: 5, deadlineAt: 1_000_000 }
    })
    accepted(store.draft({ draft: proposal }, { candidate: null }))
    accepted(store.apply({ type: 'submit' }))
    accepted(store.decide({ type: 'authorize', budgetMicros: 800 }))
    accepted(store.apply({ type: 'queue', plan: null }))
    accepted(store.apply({ type: 'launch' }))
  }
  const freeze = (costMicros: number) => {
    const shortlist = shortlistOf(store.proposal)
    const shortlistDigest = shortlistFreezeDigest(shortlist)
    const plan = planFor('comparison', { shortlistDigest }, costMicros)
    return store.apply({ type: 'freeze-shortlist', shortlist, plan })
  }
  const confirm = (verdictId: string, costMicros: number) => {
    const { shortlistDigest } = store.proposal.links
    const base = planFor('holdout', { shortlistDigest }, costMicros)
    const plan = { ...base, basis: { ...base.basis, partition: 'holdout' } }
    return store.apply({ type: 'confirm', verdictId, plan })
  }

  it('covers the search, the comparison and the holdout check together', async () => {
    const work = new ScriptedWork()
    store.clock = work
    await searching()
    expect(codesOf(freeze(502))).toEqual(['limit_above_remaining'])
    accepted(freeze(300))
    work.now += 60_000
    await advanceProposal(store.records, store.key, work, clock(work))
    const { id } = store.judge()
    await advanceProposal(store.records, store.key, work, clock(work))
    expect(store.proposal.status).toBe('evaluated')
    // 300 and 300 are held, so 200 are left until something is known to have cost less
    expect(codesOf(confirm(id, 300))).toEqual(['limit_above_remaining'])

    work.end('work-1', 100)
    work.now += 60_000
    await advanceProposal(store.records, store.key, work, clock(work))
    expect(proposalDetail(store.records, store.key)?.spend).toEqual({
      authorizedMicros: 800,
      chargedMicros: 100,
      heldMicros: 300,
      hasUnknownCost: false
    })
    expect(accepted(confirm(id, 300)).work).toMatchObject({ kind: 'experiment', limitMicros: 300 })
    expect(sends()).toHaveLength(3)
  })

  it('never counts a cost that nobody measured as free', async () => {
    const work = new ScriptedWork()
    store.clock = work
    await searching()
    work.now += 60_000
    await advanceProposal(store.records, store.key, work, clock(work))
    work.end('work-1', null)
    work.now += 60_000
    await advanceProposal(store.records, store.key, work, clock(work))
    expect(sends()).toMatchObject([{ status: 'closed' }])
    expect(codesOf(freeze(300))).toEqual(['usage_unknown'])
  })

  it('charges an undecided trial before a larger one may be authorized', async () => {
    const work = new ScriptedWork()
    store.clock = work
    const small = store.queued()
    accepted(small.apply({ type: 'launch' }))
    work.now += 60_000
    await advanceProposal(store.records, store.key, work, clock(work))
    store.judge({ outcome: 'inconclusive' })
    await advanceProposal(store.records, store.key, work, clock(work))
    const plan = planFor('experiment-2', { cases: fixtureCases(40, { cohort: COHORT }) })
    expect(codesOf(store.apply({ type: 'retry', plan }))).toEqual(['work_outstanding'])

    work.end('work-1', 250)
    work.now += 60_000
    await advanceProposal(store.records, store.key, work, clock(work))
    accepted(store.apply({ type: 'retry', plan }))
    expect(store.proposal.earlierTrials).toMatchObject([{ chargedMicros: 250, units: 20 }])
    expect(codesOf(store.decide({ type: 'authorize', budgetMicros: 751 }))).toEqual([
      'budget_above_spend_limit'
    ])
    accepted(store.decide({ type: 'authorize', budgetMicros: 750 }))
    accepted(store.apply({ type: 'queue', plan: null }))
    expect(accepted(store.apply({ type: 'launch' })).work).toMatchObject({ limitMicros: 400 })
    // shown together with what the first authorization paid for
    expect(proposalDetail(store.records, store.key)?.spend).toMatchObject({
      authorizedMicros: 750,
      chargedMicros: 250,
      heldMicros: 400
    })
  })
})

it('does not run a trial again that a stale proposal already ran', async () => {
  const work = new ScriptedWork()
  store.clock = work
  const clock = { now: () => work.now, deadline: Infinity }
  store.queued()
  accepted(store.apply({ type: 'launch' }))
  work.now += 60_000
  await advanceProposal(store.records, store.key, work, clock)
  store.judge({ outcome: 'inconclusive' })
  work.end('work-1', 100)
  work.now += 60_000
  await advanceProposal(store.records, store.key, work, clock)
  const larger = planFor('experiment-2', { cases: fixtureCases(40, { cohort: COHORT }) })
  accepted(store.apply({ type: 'retry', plan: larger }))
  store.noteParent(digest('9'))
  expect(store.proposal.status).toBe('stale')

  // the parent went back to what it was, and somebody has the same idea again
  const { operationId } = store.proposal.earlierTrials[0]
  const second = store.other('proposal-2')
  const repeat = proposalFrom({ draft: draft({ id: 'proposal-2' }) })
  expect(second.draft({ draft: draft({ id: 'proposal-2' }) })).toMatchObject({
    kind: 'unchanged',
    proposalId: 'proposal-1'
  })
  // even a copy that got into the store some other way can't spend on it
  store.records.transaction(() => saveProposal(store.records, PROJECT, repeat, NOW))
  accepted(second.apply({ type: 'submit' }))
  accepted(second.decide({ type: 'authorize', budgetMicros: 800 }))
  accepted(second.apply({ type: 'queue', plan: planFor('experiment-3') }))
  expect(second.apply({ type: 'launch' })).toMatchObject({
    ok: false,
    reasons: [{ code: 'trial_already_launched', subject: operationId }]
  })
  expect(store.records.sends({ ...store.key, stateId: 'proposal-2' })).toEqual([])
})
