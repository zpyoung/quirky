import { afterEach, beforeEach, expect, it } from 'vitest'
import { openDatasetFixture } from '../contracts/dataset-fixture'
import { recordedStore } from '../experiments/attempt-recording'
import { invalidateFrontiers } from '../search/frontier-store'
import { readProposal } from './improvement-reads'
import { listFeedback, listFindings } from './proposal-agent-views'
import { advanceProposal, refreshEvidence } from './proposal-advance'
import { AS_OF, draft, harmfulRuns, snapshotOf } from './proposal-fixtures'
import { listProposals } from './proposal-views'
import { ScriptedWork } from './scripted-work.fixture'
import { accepted, planFor, PROJECT, StoredProposals } from './stored-proposals.fixture'

let store: StoredProposals
beforeEach(() => {
  store = new StoredProposals()
})
afterEach(() => store.db.close())

/** Each asks for another fix, so none repeats another. */
function draftMany(count: number) {
  for (let index = 1; index <= count; index += 1) {
    const id = `proposal-${index}`
    const change = {
      kind: 'product-code' as const,
      issueDraft: { title: `Fix ${index}`, body: 'Keep the newer completion.' }
    }
    accepted(store.other(id).draft({ draft: draft({ id, change }) }))
  }
}

it('pages from the newest, without a gap when others are added in between', () => {
  draftMany(5)
  const first = listProposals(store.records, PROJECT, { limit: 2 })
  expect(first).toMatchObject({ matching: 5, nextCursor: 'proposal-4' })
  accepted(store.other('proposal-6').draft({ draft: draft({ id: 'proposal-6' }) }))
  const second = listProposals(store.records, PROJECT, { limit: 2, cursor: first.nextCursor })
  const third = listProposals(store.records, PROJECT, { limit: 2, cursor: second.nextCursor })
  expect([...first.items, ...second.items, ...third.items].map(({ id }) => id)).toEqual([
    'proposal-5',
    'proposal-4',
    'proposal-3',
    'proposal-2',
    'proposal-1'
  ])
  expect(third.nextCursor).toBeNull()
  expect(listProposals(store.records, 'other-project', {}).items).toEqual([])
  expect(() => listProposals(store.records, PROJECT, { cursor: 'gone' })).toThrow('cursor_unknown')
  expect(() => listProposals(store.records, PROJECT, { limit: 51 })).toThrow()
})

it('tells an agent the same whatever a trial found, and whatever a person did with it', async () => {
  type Ending = 'running' | 'eligible' | 'rejected' | 'dismissed'
  const answers = async (ending: Ending) => {
    const project = new StoredProposals().queued({ plan: planFor('experiment-1') })
    const work = new ScriptedWork()
    project.clock = work
    const advance = () => {
      work.now += 60_000
      const clock = { now: () => work.now, deadline: Infinity }
      return advanceProposal(project.records, project.key, work, clock)
    }
    accepted(project.apply({ type: 'launch' }))
    await advance()
    const outcome = {
      running: null,
      eligible: 'eligible',
      rejected: 'rejected',
      dismissed: 'rejected'
    } as const
    const result = outcome[ending]
    if (result !== null) {
      project.judge({ outcome: result })
      work.end('work-1', 100)
      await advance()
      if (ending === 'dismissed') {
        accepted(project.decide({ type: 'dismiss', reason: 'Recall fell on the holdout.' }))
      }
    }
    // the job judges the evidence of open proposals only
    if (project.stored.isOpen) {
      const moved = harmfulRuns().map((run) => ({ ...run, model: 'model-b' }))
      refreshEvidence(project.records, project.key, snapshotOf(moved), AS_OF)
    }
    const trace = { proposer: { kind: 'agent', id: 'trace-analyst' } } as const
    const agent = {
      repeat: project.draft({ operationId: 'repeat-1' }),
      other: project.draft({ operationId: 'repeat-2' }, trace),
      feedback: listFeedback(project.records, PROJECT, {}),
      one: listFeedback(project.records, PROJECT, { proposalId: 'proposal-1' }),
      findings: listFindings(project.records, PROJECT, {})
    }
    const { status } = project.proposal
    project.db.close()
    return { agent, status }
  }
  const running = await answers('running')
  expect(running.status).toBe('testing')
  expect(running.agent.repeat).toMatchObject({
    kind: 'unchanged',
    reasons: [{ code: 'already_proposed' }]
  })
  for (const [ending, status] of [
    ['eligible', 'evaluated'],
    ['rejected', 'evaluated'],
    ['dismissed', 'dismissed']
  ] as const) {
    expect(await answers(ending)).toEqual({ agent: running.agent, status })
  }
  expect(JSON.stringify(running.agent)).not.toMatch(/validation|holdout|revision":\d|verdict/)
})

it('says that a result was withdrawn after it came back to the proposal', async () => {
  const work = new ScriptedWork()
  store.clock = work
  store.queued()
  accepted(store.apply({ type: 'launch' }))
  work.now += 60_000
  const { candidate } = store.judge()
  await advanceProposal(store.records, store.key, work, {
    now: () => work.now,
    deadline: Infinity
  })
  const { records } = store
  const datasets = await openDatasetFixture(store.db, PROJECT)
  const verdicts = async () => {
    const actor = { kind: 'user' as const, id: 'owner' }
    const all = { ...recordedStore(datasets), records }
    return (await readProposal(all, store.key.stateId, actor, work.now))?.verdicts
  }
  expect(await verdicts()).toMatchObject([{ outcome: 'eligible', withdrawal: null }])
  const subject = candidate.configurationDigest
  invalidateFrontiers(records, PROJECT, { kind: 'candidate-withdrawn', subject, at: work.now })
  expect(await verdicts()).toMatchObject([
    { outcome: 'eligible', withdrawal: 'candidate-withdrawn' }
  ])
})

it('shows an agent the denominators and the runs that speak against a finding', () => {
  const id = store.finding()
  const { items, leftOut, analysisId } = listFindings(store.records, PROJECT, {
    status: 'supported'
  })
  expect(items).toMatchObject([
    {
      id,
      tasks: { present: 12, absent: 40, unknown: 0 },
      exposures: { present: 12, absent: 40, unknown: 0 },
      supporting: { count: 12 },
      contrary: { count: 2, runIds: ['run-clean-0', 'run-clean-1'] },
      window: { from: 0, to: AS_OF / 2 }
    }
  ])
  expect(leftOut).toEqual({ ungroupedTasks: 0, excludedRuns: {} })
  expect(listFindings(store.records, PROJECT, { status: 'observation' }).items).toEqual([])
  expect(listFindings(store.records, 'other-project', { analysisId }).items).toEqual([])
})
