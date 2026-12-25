import { describe, expect, it } from 'vitest'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { configurationDigest } from '../evidence/evidence-records'
import { shortlistFreezeDigest } from '../evidence/search-objective'
import {
  ANALYST,
  CANDIDATE,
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
const HOLDOUT_PLAN = digest('5')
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
const repeatable = { currentParent: PARENT_DIGEST, limitMicros: 800, spentMicros: 0 } as const
const judged = (changes: Partial<EvaluationVerdict> = {}, recallLow?: number) => ({
  type: 'verdict' as const,
  verdict: verdict(PLAN, changes, recallLow)
})
const offer = (verdictId: string, currentParent = PARENT_DIGEST) => ({
  type: 'offer' as const,
  verdictId,
  currentParent
})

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

it('takes a known diff from draft to offer with search switched off', () => {
  const off = { searchAvailable: false }
  const evaluated = apply(
    direct,
    { ...submit, ...off },
    authorize,
    { ...queue, ...off },
    { ...launch, ...off },
    judged()
  )
  const { id } = verdict(PLAN)
  const offered = apply(evaluated, offer(id))
  expect(offered.status).toBe('offered')
  expect(offered.history.map(({ to }) => to)).toEqual([
    'in-review',
    'authorized',
    'queued',
    'testing',
    'evaluated',
    'offered'
  ])
  expect(proposalSchema.parse(offered)).toEqual(offered)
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

  it('refuses the proposer as evaluator, messenger or the one who offers', () => {
    expect(refused(testing, judged({ evaluator: ANALYST }))).toEqual(['evaluator_is_proposer'])
    expect(refused(testing, { ...judged(), actor: ANALYST })).toEqual(['actor_is_proposer'])
    const evaluated = apply(testing, judged())
    expect(refused(evaluated, { ...offer(verdict(PLAN).id), actor: ANALYST })).toEqual([
      'actor_is_proposer'
    ])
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
  ])('does not offer a result with %s', (code, changes, recallLow) => {
    const evaluated = apply(testing, judged(changes, recallLow))
    expect(refused(evaluated, offer(verdict(PLAN).id))).toEqual([code])
  })

  it('lets running work finish after the parent changed, but does not offer it', () => {
    const evaluated = apply(
      testing,
      { type: 'parent-changed', currentParent: NEW_PARENT },
      judged()
    )
    expect(evaluated.status).toBe('evaluated')
    expect(refused(evaluated, offer(verdict(PLAN).id, NEW_PARENT))).toEqual(['parent_changed'])
  })
})

describe('trying again after an inconclusive trial', () => {
  const undecided = apply(testing, judged({ outcome: 'inconclusive' }))
  const LARGER_PLAN = digest('8')
  const retry = {
    type: 'retry',
    trial: { planDigest: PLAN, units: 30 },
    plan: { planDigest: LARGER_PLAN, units: 90 },
    limitMicros: 800,
    currentParent: PARENT_DIGEST,
    spentMicros: 200
  } as const
  const requeue = { ...queue, operationId: 'operation-2', planDigest: LARGER_PLAN }

  it('starts a linked trial of its own and keeps the old result as it was', () => {
    const again = apply(undecided, retry)
    expect(again).toMatchObject({ status: 'in-review', authorization: null })
    expect(again.trialIdentity).not.toBe(undecided.trialIdentity)
    expect(again.earlierTrials).toEqual([
      {
        trialIdentity: undecided.trialIdentity,
        operationId: 'operation-1',
        planDigest: PLAN,
        units: 30,
        chargedMicros: 200,
        verdicts: undecided.links.verdicts
      }
    ])
    const running = apply(again, authorize, requeue, launch)
    expect(refused(running, judged({ id: 'late-verdict' }))).toEqual(['plan_mismatch'])
    const result = verdict(LARGER_PLAN)
    const evaluated = apply(running, { type: 'verdict', verdict: result })
    expect(evaluated.links.verdicts.map(({ id }) => id)).toEqual([result.id])
    expect(evaluated.earlierTrials).toEqual(again.earlierTrials)
    expect(refused(evaluated, offer(verdict(PLAN).id))).toEqual(['verdict_unknown'])
    const offered = apply(evaluated, offer(result.id))
    expect(offered.status).toBe('offered')
    expect(proposalSchema.parse(offered)).toEqual(offered)
  })

  it('needs an inconclusive result and a larger plan that nobody used before', () => {
    const { trial, plan } = retry
    expect(refused(apply(testing, judged({ outcome: 'rejected' })), retry)).toEqual([
      'trial_not_inconclusive'
    ])
    expect(refused(apply(testing, judged()), retry)).toEqual(['trial_not_inconclusive'])
    expect(refused(undecided, { ...retry, plan: { ...plan, units: 30 } })).toEqual([
      'plan_not_larger'
    ])
    expect(refused(undecided, { ...retry, plan: { ...plan, planDigest: PLAN } })).toEqual([
      'plan_repeated'
    ])
    expect(refused(undecided, { ...retry, trial: { ...trial, planDigest: digest('7') } })).toEqual([
      'plan_mismatch'
    ])
    expect(refused(undecided, { ...retry, actor: ANALYST })).toEqual(['actor_is_proposer'])
    expect(refused(undecided, { ...retry, currentParent: NEW_PARENT })).toEqual(['parent_changed'])

    const third = { trial: plan, plan: { planDigest: PLAN, units: 200 } }
    const twice = apply(apply(undecided, retry, authorize, requeue, launch), {
      type: 'verdict',
      verdict: verdict(LARGER_PLAN, { outcome: 'inconclusive' })
    })
    expect(refused(twice, { ...retry, ...third })).toEqual(['plan_repeated'])
  })

  it('needs new money within what the spend limit still leaves', () => {
    const again = apply(undecided, retry)
    expect(refused(again, { ...authorize, budgetMicros: 801, spentMicros: 200 })).toEqual([
      'budget_above_spend_limit'
    ])
    expect(refused(undecided, { ...retry, limitMicros: 801 })).toEqual(['plan_above_spend_limit'])
  })

  it('runs the plan and the operation it announced', () => {
    const waiting = apply(undecided, retry, authorize)
    expect(refused(waiting, { ...requeue, planDigest: digest('7') })).toEqual(['plan_mismatch'])
    expect(refused(waiting, { ...requeue, planDigest: null })).toEqual(['plan_missing'])
    expect(refused(waiting, { ...requeue, operationId: 'operation-1' })).toEqual([
      'operation_repeated'
    ])
  })

  it('tells the proposer nothing, and still recognises a repeat of the proposal', () => {
    const again = apply(undecided, retry)
    expect(proposerFeedback(again)).toEqual(proposerFeedback(testing))
    const retired = apply(again, { type: 'parent-changed', currentParent: NEW_PARENT })
    expect(retired.status).toBe('stale')
    expect(proposerFeedback(retired)).toEqual(proposerFeedback(testing))
    const evaluated = apply(again, authorize, requeue, launch, {
      type: 'verdict',
      verdict: verdict(LARGER_PLAN)
    })
    const repeat = proposalFrom({ draft: draft({ id: 'proposal-2' }) })
    expect(mergeProposal([evaluated], repeat).kind).toBe('unchanged')
  })
})

describe('searches', () => {
  const searching = apply(search, submit, authorize, { ...queue, planDigest: null }, launch)
  const shortlist = shortlistOf(search)
  const frozen = { type: 'shortlist-frozen' as const, shortlist, planDigest: PLAN, ...affordable }
  const shortlistDigest = shortlistFreezeDigest(shortlist)
  const validated = apply(searching, frozen, judged({ shortlistDigest }))
  const { id } = verdict(PLAN)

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

  it('offers a search winner only after a holdout check', () => {
    expect(refused(validated, offer(id))).toEqual(['holdout_required'])
    const confirming = apply(validated, {
      type: 'confirm',
      verdictId: id,
      planDigest: HOLDOUT_PLAN,
      ...affordable
    })
    const { basis } = verdict(PLAN)
    const final = verdict(HOLDOUT_PLAN, {
      shortlistDigest,
      basis: { ...basis, partition: 'holdout' }
    })
    const confirmed = apply(confirming, { type: 'verdict', verdict: final })
    expect(apply(confirmed, offer(final.id)).status).toBe('offered')
    expect(
      refused(confirmed, {
        type: 'confirm',
        verdictId: final.id,
        planDigest: digest('7'),
        ...affordable
      })
    ).toEqual(['already_confirmed'])
  })

  it('starts no further experiment without money or on an expired parent', () => {
    const confirm = {
      type: 'confirm',
      verdictId: id,
      planDigest: HOLDOUT_PLAN,
      ...affordable
    } as const
    const spent = { usage: { ...usage, remainingMicros: 0 } }
    for (const [proposal, step] of [
      [searching, frozen],
      [validated, confirm]
    ] as const) {
      expect(refused(proposal, { ...step, ...spent })).toEqual(['budget_exhausted'])
      expect(refused(proposal, { ...step, currentParent: NEW_PARENT })).toEqual(['parent_changed'])
    }
  })

  it('does not let a search pick its winner on the holdout', () => {
    const { basis } = verdict(PLAN)
    const early = apply(
      searching,
      frozen,
      judged({ shortlistDigest, basis: { ...basis, partition: 'holdout' } })
    )
    expect(refused(early, offer(id))).toEqual(['holdout_used_early'])
    expect(
      refused(early, { type: 'confirm', verdictId: id, planDigest: HOLDOUT_PLAN, ...affordable })
    ).toEqual(['holdout_used_early'])
  })

  it('repeats only the undecided part of a search, without searching again', () => {
    const [first] = shortlist.candidates
    const second = {
      ...CANDIDATE,
      id: 'second',
      configuration: {
        ...CANDIDATE.configuration,
        definition: { ...CANDIDATE.configuration.definition, digest: digest('9') }
      }
    }
    const pair = { ...shortlist, candidates: first ? [first, second] : [] }
    const secondDigest = configurationDigest(second.configuration)
    const ofPair = { shortlistDigest: shortlistFreezeDigest(pair) }
    const half = apply(
      searching,
      { ...frozen, shortlist: pair },
      judged({ ...ofPair, outcome: 'rejected' })
    )
    const retry = {
      type: 'retry',
      trial: { planDigest: PLAN, units: 30 },
      plan: { planDigest: digest('8'), units: 90 },
      ...repeatable
    } as const
    expect(refused(half, retry)).toEqual(['verdict_outstanding'])
    const undecided = apply(
      half,
      judged({
        ...ofPair,
        id: 'verdict-second',
        outcome: 'inconclusive',
        candidate: { configurationDigest: secondDigest, constraints: [], measurements: {} }
      })
    )
    const again = apply(
      undecided,
      retry,
      authorize,
      { ...queue, operationId: 'operation-2', planDigest: digest('8'), searchAvailable: false },
      { ...launch, searchAvailable: false }
    )
    expect(again.status).toBe('testing')
    expect(again.links.shortlisted).toEqual([secondDigest])
  })

  it('repeats an undecided holdout check and keeps the validation result', () => {
    const { basis } = verdict(PLAN)
    const holdout = (planDigest: string, changes: Partial<EvaluationVerdict> = {}) => ({
      type: 'verdict' as const,
      verdict: verdict(planDigest, {
        shortlistDigest,
        basis: { ...basis, partition: 'holdout' },
        ...changes
      })
    })
    const undecided = apply(
      validated,
      { type: 'confirm', verdictId: id, planDigest: HOLDOUT_PLAN, ...affordable },
      holdout(HOLDOUT_PLAN, { outcome: 'inconclusive' })
    )
    const plan = { planDigest: digest('8'), units: 90 }
    const evaluated = apply(
      undecided,
      { type: 'retry', trial: { planDigest: HOLDOUT_PLAN, units: 30 }, plan, ...repeatable },
      authorize,
      { ...queue, operationId: 'operation-2', planDigest: plan.planDigest },
      launch,
      holdout(plan.planDigest)
    )
    expect(evaluated.links.planDigests).toEqual([PLAN, plan.planDigest])
    expect(evaluated.links.verdicts.map(({ partition }) => partition)).toEqual([
      'validation',
      'holdout'
    ])
    expect(apply(evaluated, offer(verdict(plan.planDigest).id)).status).toBe('offered')
  })

  it('spends no holdout on a candidate that lost on validation data', () => {
    const lost = apply(searching, frozen, judged({ shortlistDigest, outcome: 'rejected' }))
    expect(
      refused(lost, { type: 'confirm', verdictId: id, planDigest: HOLDOUT_PLAN, ...affordable })
    ).toEqual(['verdict_not_eligible'])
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
  const evaluated = apply(testing, judged({ effects: bare }))
  expect(refused(evaluated, offer(verdict(PLAN).id))).toEqual(['hypothesis_not_supported'])
})
