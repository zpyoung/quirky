import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { shortlistFreezeDigest } from '../evidence/search-objective'
import { fixtureCases } from '../experiments/experiment-fixtures'
import type { ExperimentPlan } from '../experiments/experiment-plan'
import { openExperiment } from '../experiments/experiment-runner'
import { advanceProposal } from './proposal-advance'
import { COHORT, digest, objective, objectiveDraft, shortlistOf } from './proposal-fixtures'
import { ScriptedWork } from './scripted-work.fixture'
import { accepted, codesOf, planFor, PROJECT, StoredProposals } from './stored-proposals.fixture'

let store: StoredProposals
let work: ScriptedWork
beforeEach(() => {
  store = new StoredProposals()
  work = new ScriptedWork()
  store.clock = work
})
afterEach(() => store.db.close())

const advance = () => {
  work.now += 60_000
  const clock = { now: () => work.now, deadline: Infinity }
  return advanceProposal(store.records, store.key, work, clock)
}
const authorized = () => {
  accepted(store.draft())
  accepted(store.apply({ type: 'submit' }))
  accepted(store.decide({ type: 'authorize', budgetMicros: 800 }))
}
const queue = (plan: unknown) => store.apply({ type: 'queue', plan })

it('refuses a plan that is too small for its best result to be offered', () => {
  authorized()
  const cases = (count: number) => fixtureCases(count, { cohort: COHORT })
  // two cases of one issue are one unit
  const paired = cases(20).map((entry, index) =>
    index === 1 ? { ...entry, familyId: cases(1)[0].familyId } : entry
  )
  expect(codesOf(queue(planFor('small', { cases: cases(19) })))).toEqual(['sample_below_minimum'])
  expect(codesOf(queue(planFor('paired', { cases: paired })))).toEqual(['sample_below_minimum'])
  accepted(queue(planFor('enough', { cases: cases(20) })))
})

describe('a plan that ran outside the proposal', () => {
  /** The same operation names the same experiment in every store, so its plan is known early. */
  const openElsewhere = ({ records }: StoredProposals) =>
    accepted(
      openExperiment(
        records,
        { enforcesLimits: true, nature: 'simulated' },
        { projectKey: PROJECT, operationId: 'elsewhere', draft: planFor('any') },
        1
      )
    ).key.stateId

  it('cannot be queued once its experiment is open, before any result', () => {
    authorized()
    const experimentId = openElsewhere(store)
    expect(codesOf(queue(planFor(experimentId)))).toEqual(['plan_already_run'])
    accepted(queue(planFor('experiment-2')))
  })

  it('cannot be launched when it was opened or judged while it waited', () => {
    const scratch = new StoredProposals()
    store.queued({ plan: planFor(openElsewhere(scratch)) })
    scratch.db.close()
    openElsewhere(store)
    expect(codesOf(store.apply({ type: 'launch' }))).toEqual(['plan_already_run'])

    accepted(store.decide({ type: 'authorize', budgetMicros: 800 }))
    accepted(queue(planFor('experiment-3')))
    store.judge()
    expect(codesOf(store.apply({ type: 'launch' }))).toEqual(['plan_already_run'])
    expect(store.records.sends(store.key)).toEqual([])
  })
})

describe('the comparison after a search', () => {
  const freeze = (changes: Partial<ExperimentPlan> = {}, extra = 0) => {
    const base = shortlistOf(store.proposal)
    const [candidate] = base.candidates
    const more = Array.from({ length: extra }, (_, index) => ({
      ...candidate,
      id: `extra-${index}`,
      configuration: {
        ...candidate.configuration,
        definition: { ...candidate.configuration.definition, digest: digest(String(index)) }
      }
    }))
    const shortlist = { ...base, candidates: [candidate, ...more] }
    const plan = planFor('comparison', { shortlistDigest: shortlistFreezeDigest(shortlist) })
    const candidates = shortlist.candidates.map((entry) => ({
      ...plan.candidates[0],
      armId: entry.id,
      candidate: entry
    }))
    return store.apply({
      type: 'freeze-shortlist',
      shortlist,
      plan: { ...plan, candidates, ...changes }
    })
  }
  beforeEach(async () => {
    const limits = { costMicros: 400, activeMs: 1_000, attempts: 5, deadlineAt: 1_000_000 }
    const draft = objectiveDraft({ limits, minimumUnits: 21 })
    accepted(store.draft({ draft }, { candidate: null }))
    accepted(store.apply({ type: 'submit' }))
    accepted(store.decide({ type: 'authorize', budgetMicros: 1_000 }))
    accepted(store.apply({ type: 'queue', plan: null }))
    accepted(store.apply({ type: 'launch' }))
    await advance()
    work.end('work-1', 100)
    await advance()
  })
  const cases = fixtureCases(21, { cohort: COHORT })

  it('keeps the terms that the objective set', () => {
    const { basis, metrics } = planFor('comparison')
    const other = { id: 'easier', revision: 9, digest: digest('8') }
    const easier = metrics.map((metric) =>
      metric.role === 'primary'
        ? { ...metric, definition: { ...metric.definition, limit: 0.1 } }
        : metric
    )
    const refusals: [Partial<ExperimentPlan>, string][] = [
      [{}, 'sample_below_minimum'],
      [{ cases, constraints: ['something-else'] }, 'constraint_not_checked'],
      [{ cases, basis: { ...basis, scoring: other } }, 'scoring_mismatch'],
      [{ cases, basis: { ...basis, dataset: other } }, 'dataset_mismatch'],
      [{ cases, basis: { ...basis, environment: digest('8') } }, 'environment_mismatch'],
      [{ cases, metrics: easier }, 'metric_mismatch']
    ]
    for (const [changes, code] of refusals) {
      expect(codesOf(freeze(changes))).toEqual([code])
    }
    const { shortlistLimit } = objective()
    expect(codesOf(freeze({ cases }, shortlistLimit))).toEqual(['shortlist_above_limit'])
    accepted(freeze({ cases }))
  })

  it('does not lead to an offer when no result says that a constraint was kept', async () => {
    accepted(freeze({ cases }))
    await advance()
    const [configurationDigest] = store.proposal.links.shortlisted
    store.judge({ candidate: { configurationDigest, constraints: [], measurements: {} } })
    await advance()
    const [{ offerBlockers }] = store.proposal.links.verdicts
    expect(offerBlockers.map(({ code }) => code)).toEqual([
      'holdout_required',
      'constraint_not_shown_kept'
    ])
  })
})
