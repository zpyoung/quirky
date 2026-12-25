import { afterEach, beforeEach, expect, it } from 'vitest'
import { fixtureCases } from '../experiments/experiment-fixtures'
import { listFeedback, listFindings } from './proposal-agent-views'
import { advanceProposal, refreshEvidence } from './proposal-advance'
import { AS_OF, COHORT, digest, draft, harmfulRuns, snapshotOf } from './proposal-fixtures'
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
  expect(() => listProposals(store.records, PROJECT, { cursor: 'gone' })).toThrow('cursor_unknown')
  expect(() => listProposals(store.records, PROJECT, { limit: 51 })).toThrow()
})

it('finds closed proposals by status and shows what each source counted', () => {
  draftMany(3)
  const second = store.other('proposal-2')
  accepted(second.decide({ type: 'dismiss', reason: 'Not now.' }))
  const { items, matching } = listProposals(store.records, PROJECT, { statuses: ['dismissed'] })
  expect(matching).toBe(1)
  expect(items).toMatchObject([
    {
      id: 'proposal-2',
      revision: 2,
      denominators: [
        {
          tasks: { present: 12, absent: 40, unknown: 0 },
          outcomes: {
            present: { succeeded: 0, failed: 12, unknown: 0 },
            absent: { succeeded: 38, failed: 2, unknown: 0 }
          },
          coverage: 1
        }
      ]
    }
  ])
  expect(listProposals(store.records, 'other-project', {}).items).toEqual([])
})

it('tells an agent the same whatever a trial found, and whatever a person did with it', async () => {
  type Ending = 'running' | 'eligible' | 'rejected' | 'offered' | 'dismissed' | 'stale'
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
      offered: 'eligible',
      dismissed: 'rejected',
      stale: 'inconclusive'
    } as const
    const result = outcome[ending]
    if (result !== null) {
      const { id: verdictId } = project.judge({ outcome: result })
      work.end('work-1', 100)
      await advance()
      if (ending === 'offered') {
        accepted(project.apply({ type: 'offer', verdictId }))
      }
      if (ending === 'dismissed') {
        accepted(project.decide({ type: 'dismiss', reason: 'Recall fell on the holdout.' }))
      }
      if (ending === 'stale') {
        const cases = fixtureCases(40, { cohort: COHORT })
        accepted(project.apply({ type: 'retry', plan: planFor('experiment-2', { cases }) }))
        project.noteParent(digest('9'))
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
    ['offered', 'offered'],
    ['dismissed', 'dismissed'],
    ['stale', 'stale']
  ] as const) {
    expect(await answers(ending)).toEqual({ agent: running.agent, status })
  }
  expect(JSON.stringify(running.agent)).not.toMatch(/validation|holdout|revision":\d|verdict/)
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
