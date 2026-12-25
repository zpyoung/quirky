import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { decisionReason } from '../evidence/evidence-records'
import { shortlistFreezeDigest } from '../evidence/search-objective'
import { fixtureCases } from '../experiments/experiment-fixtures'
import { openRun } from '../experiments/experiment-run'
import { advanceExperiment, openExperiment } from '../experiments/experiment-runner'
import { ScriptedTrials } from '../experiments/scripted-trials.fixture'
import { experimentUsage } from '../experiments/trial-ledger'
import { trialLedgerSchema } from '../experiments/trial-ledger-schema'
import { readableRecords } from '../records/readable-records.fixture'
import { advanceProposal, refreshEvidence } from './proposal-advance'
import type { ProposalCommand } from './proposal-command-events'
import {
  AS_OF,
  COHORT,
  digest,
  draft,
  EVALUATOR,
  harmfulRuns,
  objectiveDraft,
  shortlistOf,
  snapshotOf,
  verdict
} from './proposal-fixtures'
import { proposalDetail } from './proposal-views'
import type { ProposalWork } from './proposal-work-ports'
import { sendProposalWork } from './proposal-work-settlement'
import { analysisSnapshotSchema, type RunObservation } from './run-observation'
import { ScriptedWork, type WorkFault } from './scripted-work.fixture'
import { accepted, codesOf, planFor, PROJECT, StoredProposals } from './stored-proposals.fixture'

const MINUTE = 60_000

let store: StoredProposals
let work: ScriptedWork
beforeEach(() => {
  store = new StoredProposals()
  work = new ScriptedWork()
  store.clock = work
})
afterEach(() => store.db.close())

const clock = { now: () => work.now, deadline: Infinity }
const sends = () => store.records.sends(store.key)
const statuses = () => sends().map(({ status }) => status)
const ids = () => new Set(work.arrived.map(({ operationId }) => operationId))

/** Each step gets a new reader of the store, as after a restart. */
const advance = () => advanceProposal(readableRecords(store.db), store.key, work, clock)
const wait = (ms = 5 * MINUTE) => {
  work.now += ms
  return advance()
}

/** A dead step never answers, so the test goes on without it. */
const settledOrDead = (step: Promise<unknown>): Promise<unknown> =>
  Promise.race([step, new Promise((resolve) => setImmediate(resolve))])

function failOnce(call: string, fault: WorkFault) {
  let isDone = false
  work.faultOf = (name) => {
    if (isDone || name !== call) {
      return null
    }
    isDone = true
    return fault
  }
}

async function launch(target = store) {
  const { work: request } = accepted(target.apply({ type: 'launch' }))
  if (request === null) {
    throw new Error('work_missing')
  }
  await settledOrDead(sendProposalWork(target.records, target.key, work, request, clock))
  return request
}

describe('paid work', () => {
  it.each(['lose-request', 'lose-answer', 'hang-before', 'hang-after'] as const)(
    'starts once and is found again after %s',
    async (fault) => {
      store.queued()
      failOnce('start', fault)
      await launch()
      expect(statuses()).toEqual(['unknown'])
      // the first request may still be on its way
      await wait(MINUTE - 1)
      expect(work.arrived).toHaveLength(fault === 'lose-answer' || fault === 'hang-after' ? 1 : 0)

      await wait(1)
      expect(statuses()).toEqual(['running'])
      expect([work.runs.size, ids().size]).toEqual([1, 1])
      expect(store.proposal.status).toBe('testing')
    }
  )

  it('is sent although the worker died between the commit and the request', async () => {
    store.queued()
    accepted(store.apply({ type: 'launch' }))
    await wait()
    expect([work.runs.size, statuses()]).toEqual([1, ['running']])
  })

  it('can never start twice when the first request arrives very late', async () => {
    store.queued()
    failOnce('start', 'lose-request')
    const late = await launch()
    work.faultOf = () => 'lose-answer'
    await wait(6 * MINUTE)
    work.faultOf = () => null
    // only the refusal of the expired request shows that nothing ran
    await wait()
    expect(sends()).toMatchObject([
      { status: 'closed', reply: { refusal: { code: 'approval_expired' }, chargedMicros: 0 } }
    ])
    expect(store.proposal).toMatchObject({ status: 'authorized', links: { planDigests: [] } })

    accepted(store.apply({ type: 'queue', plan: planFor('experiment-2') }))
    await launch()
    expect(await work.start(late)).toMatchObject({ status: 'not-started' })
    expect(work.runs.size).toBe(1)
  })

  it('goes on waiting while the receiver is only unavailable', async () => {
    store.queued()
    work.isUnavailable = true
    await launch()
    await wait(MINUTE)
    expect([statuses(), store.proposal.status]).toEqual([['unknown'], 'testing'])
    work.isUnavailable = false
    await wait(2 * MINUTE)
    expect(statuses()).toEqual(['running'])
  })

  it('is not opened again by an answer that comes after it has ended', async () => {
    store.queued()
    const { work: request } = accepted(store.apply({ type: 'launch' }))
    const { promise: answered, resolve: answer } = Promise.withResolvers<void>()
    const slow: ProposalWork = {
      start: async (sent) => {
        const reply = await work.start(sent)
        await answered
        return reply
      },
      find: (operationId) => work.find(operationId),
      observe: (reference) => work.observe(reference),
      stop: (operationId, reference) => work.stop(operationId, reference)
    }
    if (request === null) {
      throw new Error('work_missing')
    }
    const step = sendProposalWork(store.records, store.key, slow, request, clock)
    await wait(MINUTE)
    work.end('work-1', 100)
    await wait()
    const ended = sends()
    expect(ended).toMatchObject([{ status: 'closed', reply: { chargedMicros: 100 } }])
    answer()
    await step
    expect(sends()).toEqual(ended)
  })

  it('is settled once when two steps overlap', async () => {
    store.queued()
    accepted(store.apply({ type: 'launch' }))
    work.now += MINUTE
    await Promise.all([advance(), advance()])
    expect([work.runs.size, ids().size, statuses()]).toEqual([1, 1, ['running']])
    store.judge()
    await Promise.all([wait(), advance()])
    expect(store.proposal.links.verdicts).toHaveLength(1)
    expect(store.proposal.history.filter(({ type }) => type === 'verdict')).toHaveLength(1)
  })
})

describe('a refusal', () => {
  it('puts every kind of start back to where it waited', async () => {
    const limits = { costMicros: 400, activeMs: 1_000, attempts: 5, deadlineAt: 10_000_000 }
    accepted(store.draft({ draft: objectiveDraft({ limits }) }, { candidate: null }))
    accepted(store.apply({ type: 'submit' }))
    accepted(store.decide({ type: 'authorize', budgetMicros: 1_000 }))
    const queueSearch = () => accepted(store.apply({ type: 'queue', plan: null }))
    const refuse = async (send: () => unknown) => {
      send()
      work.refusal = decisionReason('no_capacity')
      await wait(MINUTE)
      work.refusal = null
      return store.proposal.status
    }
    queueSearch()
    expect(await refuse(() => accepted(store.apply({ type: 'launch' })))).toBe('authorized')
    queueSearch()
    await launch()
    work.end('work-1', 100)
    await wait()

    const shortlist = shortlistOf(store.proposal)
    const shortlistDigest = shortlistFreezeDigest(shortlist)
    const freeze = (name: string) =>
      accepted(
        store.apply({
          type: 'freeze-shortlist',
          shortlist,
          plan: planFor(name, { shortlistDigest })
        })
      )
    expect(await refuse(() => freeze('comparison-1'))).toBe('searching')
    expect(store.proposal.links).toMatchObject({ shortlistDigest: null, planDigests: [] })
    freeze('comparison-2')
    await wait(MINUTE)
    work.end('work-2', 100)
    const { id: verdictId } = store.judge()
    await wait()

    const confirm = (name: string) => {
      const base = planFor(name, { shortlistDigest })
      const plan = { ...base, basis: { ...base.basis, partition: 'holdout' } }
      return accepted(store.apply({ type: 'confirm', verdictId, plan }))
    }
    expect(await refuse(() => confirm('holdout-1'))).toBe('evaluated')
    expect(store.proposal.links.planDigests).toHaveLength(1)
    confirm('holdout-2')
    expect(store.proposal.status).toBe('testing')
    // three refusals cost nothing, two runs cost 100 each and the last one holds its limit
    expect(proposalDetail(store.records, store.key)?.spend).toMatchObject({
      chargedMicros: 200,
      heldMicros: 400
    })
  })
})

describe('a dismissal', () => {
  const dismiss = () => accepted(store.decide({ type: 'dismiss', reason: 'Not worth it.' }))

  it('stops running work, and stays open until that has ended', async () => {
    store.queued()
    const { operationId } = await launch()
    dismiss()
    expect([statuses(), store.stored.isOpen]).toEqual([['stopping'], true])
    failOnce('stop', 'lose-request')
    expect((await advance()).isOpen).toBe(true)
    expect(work.stops).toEqual([])
    expect((await wait()).isOpen).toBe(false)
    expect(work.stops).toEqual([operationId])
    expect(proposalDetail(store.records, store.key)?.spend).toMatchObject({ chargedMicros: 50 })
  })

  it('finds and stops work whose start it never heard of', async () => {
    store.queued()
    failOnce('start', 'lose-answer')
    await launch()
    dismiss()
    await wait(MINUTE)
    expect(statuses()).toEqual(['stopping'])
    await advance()
    expect([statuses(), store.stored.isOpen]).toEqual([['closed'], false])
  })

  it('sends nothing for a dismissed proposal until only a refusal can follow', async () => {
    store.queued()
    failOnce('start', 'lose-request')
    await launch()
    dismiss()
    await wait(MINUTE)
    expect([work.arrived.length, statuses()]).toEqual([0, ['unknown']])
    await wait()
    expect([work.runs.size, statuses(), store.stored.isOpen]).toEqual([0, ['closed'], false])
    expect(store.proposal.status).toBe('dismissed')
  })
})

describe('a result', () => {
  it('counts only once the proposal knows that its own work ran', async () => {
    store.queued()
    failOnce('start', 'lose-request')
    await launch()
    store.judge()
    await advance()
    expect(store.proposal).toMatchObject({ status: 'testing', links: { verdicts: [] } })
    await wait(MINUTE)
    expect(statuses()).toEqual(['running'])
    expect(store.proposal.status).toBe('evaluated')
  })

  it('that is offered starts no work that was still unknown', async () => {
    const limits = { costMicros: 100, activeMs: 1_000, attempts: 5, deadlineAt: 10_000_000 }
    accepted(store.draft({ draft: objectiveDraft({ limits }) }, { candidate: null }))
    accepted(store.apply({ type: 'submit' }))
    accepted(store.decide({ type: 'authorize', budgetMicros: 1_000 }))
    accepted(store.apply({ type: 'queue', plan: null }))
    // the search itself is never found
    work.faultOf = () => 'lose-request'
    await launch()
    work.faultOf = () => null
    const shortlist = shortlistOf(store.proposal)
    const shortlistDigest = shortlistFreezeDigest(shortlist)
    const judged = async (command: ProposalCommand, partition: 'validation' | 'holdout') => {
      const { work: request } = accepted(store.apply(command))
      if (request === null) {
        throw new Error('work_missing')
      }
      await sendProposalWork(store.records, store.key, work, request, clock)
      const { id } = store.judge({ basis: { ...verdict(digest('1')).basis, partition } })
      await advance()
      return id
    }
    const plan = planFor('comparison', { shortlistDigest })
    const first = await judged({ type: 'freeze-shortlist', shortlist, plan }, 'validation')
    const basis = { ...plan.basis, partition: 'holdout' as const }
    const holdout = { ...plan, experimentId: 'holdout', basis }
    const verdictId = await judged({ type: 'confirm', verdictId: first, plan: holdout }, 'holdout')
    accepted(store.apply({ type: 'offer', verdictId }))
    await wait(MINUTE)
    expect(work.arrived.map(({ kind }) => kind)).toEqual(['experiment', 'experiment'])
  })

  it('that does not fit the proposal is reported and never recorded', async () => {
    store.queued()
    await launch()
    store.judge({ basis: { ...verdict(digest('1')).basis, cohort: { ...COHORT, risk: 'low' } } })
    expect((await wait()).problems.map(({ code }) => code)).toEqual(['cohort_mismatch'])
    expect(store.proposal).toMatchObject({ status: 'testing', links: { verdicts: [] } })
  })

  it('comes from the experiment that the proposal launched, and can be simulated', async () => {
    const operationId = 'open-1'
    const scratch = new StoredProposals()
    const plan = planFor('any', { cases: fixtureCases(25, { cohort: COHORT }) }, 4_000)
    const metrics = plan.metrics.filter(({ role }) => role !== 'guardrail')
    // the experiment names itself after its operation, so its final plan is known only here
    const known = accepted(
      openExperiment(
        scratch.records,
        { enforcesLimits: true, nature: 'simulated' },
        { projectKey: PROJECT, operationId, draft: { ...plan, metrics } },
        1
      )
    )
    const experiment = openRun(scratch.records, known.key)
    if (experiment === null) {
      throw new Error('experiment_missing')
    }
    const { frozen } = experiment.run
    const trials = new ScriptedTrials(frozen)
    trials.scriptOf = ({ armId }) => ({
      costMicros: 5,
      result: {
        measurements: {
          recall: { value: armId === 'candidate' ? 1 : 0, quality: 'reported' }
        }
      }
    })
    const ledger = () => trialLedgerSchema.parse(store.records.state(known.key)?.state)
    const started = { status: 'started', reference: known.key.stateId } as const
    const runner: ProposalWork = {
      start: async ({ planDigest }) => {
        const opened = accepted(
          openExperiment(
            store.records,
            trials,
            { projectKey: PROJECT, operationId, draft: frozen.plan },
            trials.now
          )
        )
        expect(opened.digest).toBe(planDigest)
        return started
      },
      find: async () => (store.records.state(known.key) ? started : { status: 'missing' }),
      observe: async () => {
        const usage = experimentUsage(ledger())
        return store.records.state(known.key)?.isOpen || !usage
          ? { status: 'running' }
          : {
              status: 'ended',
              chargedMicros: (usage.limitMicros ?? 0) - (usage.remainingMicros ?? 0)
            }
      },
      stop: async () => {}
    }
    const time = { now: () => trials.now, deadline: Infinity }
    accepted(
      store.draft({ draft: draft({ spendLimitMicros: 5_000, protectedOutcomes: ['permissions'] }) })
    )
    accepted(store.apply({ type: 'submit' }))
    accepted(store.decide({ type: 'authorize', budgetMicros: 5_000 }))
    accepted(store.apply({ type: 'queue', plan: frozen.plan }))
    accepted(store.apply({ type: 'launch' }))
    trials.now += MINUTE
    await advanceProposal(store.records, store.key, runner, time)

    const ports = { launcher: trials, scorer: trials, evaluator: EVALUATOR }
    while ((await advanceExperiment(store.records, ports, known.key, time)) !== 'closed') {
      trials.now += 15_000
    }
    trials.now += MINUTE
    const { problems } = await advanceProposal(store.records, store.key, runner, time)
    expect(problems).toEqual([])
    const [result] = store.proposal.links.verdicts
    expect(store.proposal.status).toBe('evaluated')
    expect(result.outcome).toBe('eligible')
    expect(codesOf(store.apply({ type: 'offer', verdictId: result.id }))).toEqual([
      'evidence_simulated'
    ])
    expect(proposalDetail(store.records, store.key)?.spend).toMatchObject({
      chargedMicros: 250,
      heldMicros: 0
    })
    scratch.db.close()
  })
})

describe('what changed since', () => {
  it('is judged by the newest records, and what decided it is kept', () => {
    accepted(store.draft())
    const moved = harmfulRuns().map((run) => ({ ...run, model: 'model-b' }))
    const at = (runs: RunObservation[], asOf: number) =>
      refreshEvidence(store.records, store.key, snapshotOf(runs, { asOf }), AS_OF)
    at(moved, 90_000)
    const before = store.stored
    // read earlier by a step that overlapped, and saved later
    expect(at(harmfulRuns(), 60_000).map(({ code }) => code)).toEqual(['snapshot_outdated'])
    expect(store.stored).toEqual(before)

    const { facts } = z
      .object({ facts: z.object({ asOf: z.number(), snapshotDigest: z.string() }) })
      .parse(store.lastEvent)
    expect(facts.asOf).toBe(90_000)
    const decided = analysisSnapshotSchema.parse(
      store.records.document(PROJECT, 'analysis-snapshot', facts.snapshotDigest)
    )
    expect(decided.observations.map(({ model }) => model)).toContain('model-b')
    at(harmfulRuns(), 95_000)
    expect(store.proposal.sources.map(({ state }) => state)).toEqual(['current'])
  })

  it('blocks the trial once newer records no longer show the evidence', () => {
    accepted(store.draft())
    accepted(store.apply({ type: 'submit' }))
    accepted(store.decide({ type: 'authorize', budgetMicros: 800 }))
    const moved = harmfulRuns().map((run) => ({ ...run, model: 'model-b' }))
    refreshEvidence(store.records, store.key, snapshotOf(moved), AS_OF)
    const { revision } = store.stored
    refreshEvidence(store.records, store.key, snapshotOf(moved), AS_OF + 1)
    expect(store.stored.revision).toBe(revision)
    expect(store.proposal.history.at(-1)).toMatchObject({ type: 'evidence-reviewed' })
    expect(codesOf(store.apply({ type: 'queue', plan: planFor('experiment-1') }))).toEqual([
      'evidence_stale'
    ])

    refreshEvidence(store.records, store.key, snapshotOf(harmfulRuns()), AS_OF)
    accepted(store.apply({ type: 'queue', plan: planFor('experiment-1') }))
  })

  it('ends a proposal that waits, and notes a new parent once for one that runs', async () => {
    store.queued()
    await launch()
    store.noteParent(digest('9'))
    store.noteParent(digest('9'))
    expect(store.proposal.status).toBe('testing')
    expect(store.proposal.history.filter(({ type }) => type === 'parent-changed')).toHaveLength(1)

    const waiting = new StoredProposals().queued()
    waiting.noteParent(digest('9'))
    expect(waiting.stored).toMatchObject({ isOpen: false, proposal: { status: 'stale' } })
    waiting.db.close()
  })
  it('ends a proposal whose work is refused after its parent has changed', async () => {
    store.queued()
    accepted(store.apply({ type: 'launch' }))
    store.noteParent(digest('9'))
    work.refusal = decisionReason('no_capacity')
    await wait(MINUTE)
    expect(store.proposal.status).toBe('authorized')
    store.noteParent(digest('9'))
    expect(store.proposal.status).toBe('stale')
  })
})
