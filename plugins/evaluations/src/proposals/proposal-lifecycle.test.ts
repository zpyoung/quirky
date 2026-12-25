import { describe, expect, it } from 'vitest'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { shortlistFreezeDigest } from '../evidence/search-objective'
import {
  ANALYST,
  digest,
  draft,
  EVALUATOR,
  objectiveDraft,
  OWNER,
  PARENT_DIGEST,
  proposalFrom,
  shortlistOf,
  verdict
} from './proposal-fixtures'
import { proposerFeedback } from './proposer-feedback'
import { foldProposal, type ProposalEvent } from './proposal-lifecycle'
import { mergeProposal } from './proposal-dedupe'
import { proposalSchema, type Proposal } from './proposal-record'

type WithoutEnvelope<T> = T extends unknown ? Omit<T, 'eventId' | 'actor' | 'at'> : never
type Step = WithoutEnvelope<ProposalEvent> & { actor?: ProposalEvent['actor'] }

const PLAN = digest('4')
const NEW_PARENT = digest('6')
const usage = { limitMicros: 800, remainingMicros: 800, remainingIsUpperBound: false }

const submit = { type: 'submit', searchAvailable: true } as const
const authorize = { type: 'authorize', budgetMicros: 800, spentMicros: 0 } as const
const queue = {
  type: 'queue',
  operationId: 'operation-1',
  currentParent: PARENT_DIGEST,
  searchAvailable: true,
  planDigest: PLAN
} as const
const launch = {
  type: 'launch',
  currentParent: PARENT_DIGEST,
  searchAvailable: true,
  usage,
  trialHolder: null
} as const
/** What a new experiment needs besides its plan. */
const affordable = { currentParent: PARENT_DIGEST, usage } as const
const judged = (changes: Partial<EvaluationVerdict> = {}, recallLow?: number) => ({
  type: 'verdict' as const,
  verdict: verdict(PLAN, changes, recallLow)
})
/** What speaks against using the newest result. */
const blockers = ({ links }: Proposal) =>
  links.verdicts.at(-1)?.offerBlockers.map(({ code }) => code)

const toEvent = (step: Step, eventId: string): ProposalEvent => ({
  ...step,
  eventId,
  actor: step.actor ?? OWNER,
  at: 20_000
})
function apply(proposal: Proposal, ...steps: Step[]): Proposal {
  return steps.reduce((current, step) => {
    const event = toEvent(step, `event-${current.history.length + 1}`)
    const { proposal: next, outcome } = foldProposal(current, event)
    expect(outcome).toEqual({ ok: true, replayed: false })
    return next
  }, proposal)
}
function refused(proposal: Proposal, step: Step): string[] {
  const { proposal: next, outcome } = foldProposal(proposal, toEvent(step, 'refused'))
  expect(next).toBe(proposal)
  return outcome.ok ? [] : outcome.reasons.map(({ code }) => code)
}

const direct = proposalFrom()
const search = proposalFrom({ draft: objectiveDraft(), candidate: null })
const queued = apply(direct, submit, authorize, queue)
const testing = apply(queued, launch)

it('takes a known diff from draft to its result with search switched off', () => {
  const off = { searchAvailable: false }
  const evaluated = apply(
    direct,
    { ...submit, ...off },
    authorize,
    { ...queue, ...off },
    { ...launch, ...off },
    judged()
  )
  expect(blockers(evaluated)).toEqual([])
  expect(evaluated.history.map(({ to }) => to)).toEqual([
    'in-review',
    'authorized',
    'queued',
    'testing',
    'evaluated'
  ])
  expect(proposalSchema.parse(evaluated)).toEqual(evaluated)
})

it('leaves an objective in draft without search support, also when it disappears later', () => {
  expect(refused(search, { ...submit, searchAvailable: false })).toEqual(['search_unavailable'])
  const waiting = apply(search, submit, authorize)
  const step = { ...queue, planDigest: null }
  expect(refused(waiting, { ...step, searchAvailable: false })).toEqual(['search_unavailable'])
  expect(refused(waiting, queue)).toEqual(['plan_before_search'])
  expect(refused(apply(waiting, step), { ...launch, searchAvailable: false })).toEqual([
    'search_unavailable'
  ])
})

describe('separate people decide', () => {
  it('lets only a user other than the proposer authorize money, up to the limit', () => {
    const inReview = apply(direct, submit)
    expect(refused(inReview, { ...authorize, actor: ANALYST })).toEqual([
      'user_required',
      'actor_is_proposer'
    ])
    expect(refused({ ...inReview, proposer: OWNER }, authorize)).toEqual(['actor_is_proposer'])
    expect(refused(inReview, { ...authorize, budgetMicros: 1_001 })).toEqual([
      'budget_above_spend_limit'
    ])
  })

  it('lets only a user dismiss a proposal', () => {
    const dismiss = { type: 'dismiss' as const, reason: 'Not worth it.' }
    for (const actor of [ANALYST, EVALUATOR]) {
      expect(refused(direct, { ...dismiss, actor })).toEqual(['user_required'])
    }
    expect(apply(direct, dismiss).dismissal).toMatchObject({ actor: OWNER })
  })

  it('refuses the proposer as evaluator or messenger', () => {
    expect(refused(testing, judged({ evaluator: ANALYST }))).toEqual(['evaluator_is_proposer'])
    expect(refused(testing, { ...judged(), actor: ANALYST })).toEqual(['actor_is_proposer'])
  })
})

describe('before anything is launched', () => {
  it('notices an expired parent when queuing and at launch, and retires the draft', () => {
    const changed = { currentParent: NEW_PARENT }
    expect(refused(apply(direct, submit, authorize), { ...queue, ...changed })).toEqual([
      'parent_changed'
    ])
    expect(refused(queued, { ...launch, ...changed })).toEqual(['parent_changed'])
    expect(refused(queued, { ...launch, currentParent: null })).toEqual(['parent_unknown'])
    const stale = apply(queued, { type: 'parent-changed', ...changed })
    expect(stale.status).toBe('stale')
    expect(refused(stale, launch)).toEqual(['wrong_status'])
  })

  it('needs money that is known to be left and was authorized', () => {
    const withUsage = (changes: Partial<typeof usage>) =>
      refused(queued, { ...launch, usage: { ...usage, ...changes } })
    expect(withUsage({ remainingMicros: 0 })).toEqual(['budget_exhausted'])
    expect(withUsage({ remainingIsUpperBound: true })).toEqual(['usage_unknown'])
    expect(refused(queued, { ...launch, usage: null })).toEqual(['usage_unknown'])
    expect(withUsage({ limitMicros: 900 })).toEqual(['limit_above_authorization'])
  })

  it('launches one trial for one identity, however often it is asked', () => {
    expect(refused(queued, { ...launch, trialHolder: 'operation-2' })).toEqual([
      'trial_already_launched'
    ])
    const event = toEvent(launch, 'launch-1')
    const { proposal } = foldProposal(queued, event)
    expect(foldProposal(proposal, event)).toEqual({
      proposal,
      outcome: { ok: true, replayed: true }
    })
    expect(foldProposal(proposal, { ...event, at: 1 }).outcome).toMatchObject({
      ok: false,
      reasons: [{ code: 'event_conflict' }]
    })
    expect(refused(proposal, launch)).toEqual(['wrong_status'])
  })

  it('needs current evidence', () => {
    const sources = direct.sources.map((source) => ({ ...source, state: 'stale' as const }))
    const waiting = apply({ ...direct, sources }, submit, authorize)
    expect(refused(waiting, queue)).toEqual(['evidence_stale'])
  })

  it('never tries a product code idea', () => {
    const change = { kind: 'product-code' as const, issueDraft: { title: 'Fence', body: 'Body' } }
    const issue = apply(proposalFrom({ draft: draft({ change }) }), submit)
    expect(refused(issue, authorize)).toEqual(['nothing_to_try'])
  })
})

describe('results', () => {
  it('accepts only the result of its own plan, candidate and parent', () => {
    const other = { constraints: [], measurements: {}, configurationDigest: digest('7') }
    expect(refused(testing, judged({ planDigest: digest('7') }))).toEqual(['plan_mismatch'])
    expect(refused(testing, judged({ candidate: other }))).toEqual(['candidate_mismatch'])
    expect(refused(testing, judged({ baseline: other }))).toEqual(['parent_mismatch'])
    expect(refused(testing, judged({ shortlistDigest: digest('7') }))).toEqual([
      'shortlist_mismatch'
    ])
  })

  it('takes one result per candidate, so a trial can not be repeated until it wins', () => {
    const lost = apply(testing, judged({ outcome: 'rejected' }))
    expect(refused(lost, judged({ id: 'verdict-again' }))).toEqual(['verdict_repeated'])
  })

  const { basis, coverage, effects } = verdict(PLAN)
  it.each<[string, Partial<EvaluationVerdict>, number | undefined]>([
    ['verdict_not_eligible', { outcome: 'inconclusive' }, undefined],
    ['evidence_simulated', { nature: 'simulated' }, undefined],
    ['evidence_recorded', { origin: 'recorded' }, undefined],
    ['evidence_not_sealed', { basis: { ...basis, partition: 'development' } }, undefined],
    ['sample_below_minimum', { coverage: { ...coverage, units: 19 } }, undefined],
    ['hypothesis_not_supported', {}, 0.09],
    [
      'protected_outcome_unknown',
      { effects: Object.fromEntries(Object.entries(effects).filter(([id]) => id === 'recall')) },
      undefined
    ]
  ])('says that %s speaks against a result', (code, changes, recallLow) => {
    expect(blockers(apply(testing, judged(changes, recallLow)))).toEqual([code])
  })

  it('lets running work finish after the parent changed', () => {
    const evaluated = apply(
      testing,
      { type: 'parent-changed', currentParent: NEW_PARENT },
      judged()
    )
    expect(evaluated.status).toBe('evaluated')
  })
})

describe('searches', () => {
  const searching = apply(search, submit, authorize, { ...queue, planDigest: null }, launch)
  const shortlist = shortlistOf(search)
  const frozen = { type: 'shortlist-frozen' as const, shortlist, planDigest: PLAN, ...affordable }
  const shortlistDigest = shortlistFreezeDigest(shortlist)

  it('refuses a shortlist for another goal, with new capabilities, or from the proposer', () => {
    const [candidate] = shortlist.candidates
    expect(candidate).toBeDefined()
    const candidates = shortlist.candidates.map((entry) => ({
      ...entry,
      capabilities: ['network']
    }))
    expect(
      refused(searching, {
        ...frozen,
        shortlist: { ...shortlist, objectiveDigest: digest('7'), candidates },
        actor: ANALYST
      })
    ).toEqual(['actor_is_proposer', 'objective_mismatch', 'capability_requested'])
  })

  it('says that a search winner was never tested on holdout cases', () => {
    const validated = apply(searching, frozen, judged({ shortlistDigest }))
    expect(blockers(validated)).toEqual(['holdout_required'])
  })

  it('starts nothing more once there is a result', () => {
    const validated = apply(searching, frozen, judged({ shortlistDigest }))
    expect(refused(validated, frozen)).toEqual(['wrong_status'])
    expect(refused(validated, authorize)).toEqual(['wrong_status'])
  })

  it('starts no comparison without money or on an expired parent', () => {
    const spent = { usage: { ...usage, remainingMicros: 0 } }
    expect(refused(searching, { ...frozen, ...spent })).toEqual(['budget_exhausted'])
    expect(refused(searching, { ...frozen, currentParent: NEW_PARENT })).toEqual(['parent_changed'])
  })
})

it('tells a proposer the same whether sealed results were good, bad or not there yet', () => {
  const feedback = [
    testing,
    apply(testing, judged()),
    apply(testing, { ...judged({ outcome: 'rejected' }), actor: EVALUATOR })
  ].map(proposerFeedback)
  expect(feedback[1]).toEqual(feedback[0])
  expect(feedback[2]).toEqual(feedback[0])
  const dismiss = { type: 'dismiss' as const, reason: 'Recall fell on the validation set.' }
  expect(proposerFeedback(apply(testing, judged(), dismiss)).dismissalReason).toBeNull()
  expect(proposerFeedback(apply(direct, dismiss)).dismissalReason).toBe(dismiss.reason)
})

it('counts everyone who proposed it as a proposer', () => {
  const other = { kind: 'user' as const, id: 'second-proposer' }
  const { proposal } = mergeProposal(
    [direct],
    proposalFrom({ draft: draft({ id: 'proposal-2' }), proposer: other, origin: 'manual' })
  )
  expect(refused(apply(proposal, submit), { ...authorize, actor: other })).toEqual([
    'actor_is_proposer'
  ])
  const running = apply(proposal, submit, authorize, queue, launch)
  expect(refused(running, judged({ evaluator: other }))).toEqual(['evaluator_is_proposer'])
})

it('does not let the proposer choose the plan', () => {
  expect(refused(apply(direct, submit, authorize), { ...queue, actor: ANALYST })).toEqual([
    'actor_is_proposer'
  ])
})

it('does not take a bare point for a supported gain', () => {
  const { effects } = verdict(PLAN)
  const recall = effects.recall
  if (recall === undefined) {
    throw new Error('fixture_needs_recall')
  }
  const bare = { ...effects, recall: { ...recall, delta: { ...recall.delta, uncertainty: null } } }
  expect(blockers(apply(testing, judged({ effects: bare })))).toEqual(['hypothesis_not_supported'])
})
