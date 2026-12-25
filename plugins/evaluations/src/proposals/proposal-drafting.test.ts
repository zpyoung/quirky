import { afterEach, beforeEach, expect, it } from 'vitest'
import { refreshEvidence } from './proposal-advance'
import {
  AS_OF,
  digest,
  draft,
  harmfulRuns,
  objectiveDraft,
  OWNER,
  snapshotOf
} from './proposal-fixtures'
import { loadProposal } from './proposal-store'
import { accepted, codesOf, planFor, StoredProposals } from './stored-proposals.fixture'

let store: StoredProposals
beforeEach(() => {
  store = new StoredProposals()
})
afterEach(() => store.db.close())

const OTHER = { kind: 'agent' as const, id: 'trace-analyst' }
const again = (operationId?: string) =>
  store.draft(
    { draft: draft({ id: 'proposal-2' }), ...(operationId === undefined ? {} : { operationId }) },
    { proposer: OTHER, origin: 'trace-analysis' }
  )

it('gives a repeated draft its first answer, even after the proposal has moved on', () => {
  const first = store.draft({ operationId: 'draft-a' })
  expect(first).toMatchObject({ ok: true, kind: 'new', proposalId: 'proposal-1' })
  accepted(store.apply({ type: 'submit' }))
  accepted(store.decide({ type: 'dismiss', reason: 'Not now.' }))
  const before = store.stored
  expect(store.draft({ operationId: 'draft-a' })).toEqual(first)
  expect(store.stored).toEqual(before)
  expect(
    codesOf(store.draft({ operationId: 'draft-a', draft: draft({ title: 'Another' }) }))
  ).toEqual(['operation_conflict'])
})

it('leaves nothing behind when the worker dies before it commits, and then succeeds', () => {
  expect(() => store.draft({ operationId: 'draft-a' }, {}, store.dyingRecords())).toThrow(
    'worker_died'
  )
  expect(loadProposal(store.records, store.key)).toBeNull()
  expect(store.draft({ operationId: 'draft-a' })).toMatchObject({ ok: true, kind: 'new' })
})

it('adds a second source once and keeps what each one brought', () => {
  accepted(store.draft())
  const merged = again('draft-b')
  expect(merged).toMatchObject({ ok: true, kind: 'merged', proposalId: 'proposal-1' })
  expect(again('draft-b')).toEqual(merged)
  expect(store.proposal.sources.map(({ origin }) => origin)).toEqual([
    'run-analysis',
    'trace-analysis'
  ])
  expect(store.proposal.history.map(({ type, actor }) => [type, actor.id])).toEqual([
    ['draft', 'analyst'],
    ['evidence-merged', 'trace-analyst']
  ])
  expect(store.lastEvent).toMatchObject({
    facts: { origin: 'trace-analysis', incoming: { id: 'proposal-2' } }
  })
})

it('lets a repeat without news change nothing that a person is looking at', () => {
  accepted(store.draft())
  const before = store.stored
  expect(store.draft()).toMatchObject({ ok: true, kind: 'unchanged' })
  expect(store.stored).toEqual(before)
})

it('keeps a dismissal and its reason for a proposal that never ran', () => {
  accepted(store.draft())
  accepted(store.decide({ type: 'dismiss', reason: 'Too narrow.' }))
  expect(again()).toMatchObject({
    kind: 'dismissed-earlier',
    reasons: [{ code: 'dismissed_earlier', subject: 'Too narrow.' }]
  })
})

it('takes the proposer, the evidence and the authority from the host alone', () => {
  const claims = { proposer: OWNER, status: 'authorized', authorization: { budgetMicros: 1 } }
  expect(codesOf(store.draft({ draft: { ...draft(), ...claims } }))).toEqual(['draft_invalid'])
  const request = { draft: draft(), proposer: OWNER }
  expect(codesOf(store.draft(request))).toEqual(['request_malformed'])
  expect(codesOf(store.draft({ findingId: 'f'.repeat(64) }))).toEqual(['finding_unknown'])
  expect(loadProposal(store.records, store.key)).toBeNull()

  accepted(store.draft({ draft: objectiveDraft() }, { candidate: null }))
  expect(store.proposal).toMatchObject({ proposer: { id: 'analyst' }, authorization: null })
})

it('does not let an old finding count again after newer records refuted it', () => {
  accepted(store.draft())
  accepted(store.apply({ type: 'submit' }))
  accepted(store.decide({ type: 'authorize', budgetMicros: 800 }))
  const moved = snapshotOf(
    harmfulRuns().map((run) => ({ ...run, model: 'model-b' })),
    { asOf: AS_OF + 1 }
  )
  refreshEvidence(store.records, store.key, moved, AS_OF + 1)
  // the same runs, cited by somebody else
  const repeat = store.draft(
    { draft: draft({ id: 'proposal-2' }) },
    { proposer: OTHER, observed: moved }
  )
  expect(repeat).toMatchObject({ kind: 'merged', reasons: [{ code: 'source_kept_apart' }] })
  expect(store.proposal.sources.map(({ state }) => state)).toEqual(['stale', 'stale'])
  expect(codesOf(store.apply({ type: 'queue', plan: planFor('experiment-1') }))).toEqual([
    'evidence_stale'
  ])

  const search = objectiveDraft({ proposalId: 'proposal-3' })
  const fresh = store.draft(
    { draft: { ...search, id: 'proposal-3' } },
    { candidate: null, observed: moved }
  )
  expect(fresh).toMatchObject({ kind: 'new', reasons: [{ code: 'evidence_stale' }] })
  expect(store.other('proposal-3').proposal.sources).toMatchObject([{ state: 'stale' }])
})

it('keeps the operation IDs of an agent apart from those of people and of the plugin', () => {
  accepted(store.draft({ operationId: 'decision-1' }))
  // an ID that the plugin would give to its own note
  accepted(again(`parent-draft-${digest('9')}`))
  expect(store.proposal.sources).toHaveLength(2)
  store.noteParent(digest('9'))
  expect(store.proposal.status).toBe('stale')

  const other = store.other('proposal-2')
  accepted(other.draft({ draft: draft({ id: 'proposal-2' }), operationId: 'decision-2' }))
  const dismissal = { type: 'dismiss', reason: 'Not now.' } as const
  expect(other.decide(dismissal, { operationId: 'decision-2' })).toMatchObject({ ok: true })
})
