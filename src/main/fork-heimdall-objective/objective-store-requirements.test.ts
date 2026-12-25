import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ObjectiveEnrollmentPayloadSchema } from '../../shared/fork-heimdall-objective/contract-types'
import type { RequirementRequest } from '../../shared/fork-heimdall-objective/requirement-contract'
import { contract as baseContract } from './action-executor-test-fixtures'
import { ObjectiveDatabase } from './objective-database'
import { ObjectiveStore } from './objective-store'
import { planTask } from './requirement-tracking-test-host'

const WATCHER_ID = 'watcher-1'
const contract = ObjectiveEnrollmentPayloadSchema.parse({
  ...baseContract,
  objectiveText: 'Add an export command.',
  requirements: { version: 1, mode: 'enforced' }
})
const SCENARIOS = { kind: 'scenario', sourceId: 'specs/export.md' } as const

let database: ObjectiveDatabase
let store: ObjectiveStore

beforeEach(() => {
  database = new ObjectiveDatabase(':memory:')
  store = new ObjectiveStore(database, () => 1_000)
})
afterEach(() => database.close())

function scenarioRequest(
  baseRevision: number,
  revision: string,
  lines: readonly string[],
  overrides: Partial<Extract<RequirementRequest, { kind: 'source' }>> = {}
): RequirementRequest {
  return {
    kind: 'source',
    version: 1,
    baseRevision,
    reason: `Review scenarios at ${revision}`,
    source: { ...SCENARIOS, revision },
    text: lines.map((line, index) => `${index + 1}. ${line}`).join('\n'),
    ...overrides
  }
}

function propose(request: RequirementRequest) {
  const result = store.requirements.request(WATCHER_ID, contract, request)
  if (result.status !== 'proposed') {
    throw new Error(`Expected a proposal: ${JSON.stringify(result)}`)
  }
  return result
}

/** What the executor does once a user approved the proposal the run is showing. */
function approvePending(): void {
  const pending = store.requirements.state(WATCHER_ID, contract)?.pending
  if (!pending) {
    throw new Error('Nothing is pending')
  }
  const result = store.requirements.approve({
    watcherId: WATCHER_ID,
    projectId: 'repo-1',
    contract,
    proposalId: pending.proposalId,
    baseRevision: pending.baseRevision,
    digest: pending.digest,
    approvalEventId: 'approval-1',
    approvedAtMs: 2_000
  })
  expect(result.ok).toBe(true)
}

/** Plans one task per approved requirement, named after it. */
function planEverything(): void {
  const approved = store.requirements.approved(WATCHER_ID)
  const requirements = approved?.requirements ?? []
  const revision = store.ingestPlan(
    {
      watcherId: WATCHER_ID,
      revisionNumber: 1,
      dispatchId: 'planner-1',
      report: { plan: requirements.map(({ id }) => planTask(id)) },
      digest: 'plan-digest',
      createdAtMs: 1
    },
    {
      mappings: requirements.map(({ id, digest }) => ({
        taskKey: id,
        criterionIndex: null,
        requirements: [{ id, digest }]
      }))
    }
  )
  store.activatePlan({ watcherId: WATCHER_ID, ...revision, approvedAtMs: 2 })
}

function detail() {
  const requirements = store.requirements.detail(WATCHER_ID, contract)
  if (!requirements) {
    throw new Error('Requirements are not tracked')
  }
  return requirements
}

const itemIds = () =>
  Object.fromEntries(detail().requirements.map(({ id, source }) => [id, source.itemId]))

describe('requirement sources over time', () => {
  it('keeps scenario identities through a reorder and remaps only the edited outcome', () => {
    propose(
      scenarioRequest(0, 'commit-1', [
        'SC-1: Export writes a header row',
        'SC-2: Export quotes commas'
      ])
    )
    approvePending()
    planEverything()
    const before = itemIds()
    expect(before).toMatchObject({ R2: 'id:SC-1', R3: 'id:SC-2' })

    const { changes } = propose(
      scenarioRequest(1, 'commit-2', [
        'SC-2: Export quotes commas and newlines',
        'SC-1: Export writes a header row'
      ])
    )
    expect(changes).toEqual([
      { kind: 'corrected', requirementId: 'R3' },
      { kind: 'relinked', requirementId: 'R2' }
    ])
    expect(detail()).toMatchObject({ complete: true, approvedRevision: 1 })
    approvePending()

    expect(itemIds()).toEqual(before)
    expect(detail()).toMatchObject({ uncoveredIds: ['R3'], outdatedIds: ['R3'] })
  })

  it('never binds a retired source ID to a replacement that reuses its name', () => {
    propose(
      scenarioRequest(0, 'commit-1', ['SC-1: Export writes a header', 'SC-2: Export is fast'])
    )
    approvePending()
    planEverything()
    const removal = propose(scenarioRequest(1, 'commit-2', ['SC-1: Export writes a header']))
    expect(removal.reducedIds).toEqual(['R3'])
    approvePending()

    const { changes } = propose(
      scenarioRequest(2, 'commit-3', ['SC-1: Export writes a header', 'SC-2: Export is encrypted'])
    )
    expect(changes).toContainEqual({ kind: 'added', requirementId: 'R4', reusesSourceOf: 'R3' })
    approvePending()

    expect(detail()).toMatchObject({ uncoveredIds: ['R4'], outdatedIds: [] })
    expect(
      store.requirements
        .references(WATCHER_ID, { intent: false, sources: 'all' })
        ?.entries.filter(({ source }) => source?.itemId === 'id:SC-2')
        .map(({ id, state }) => [id, state])
    ).toEqual([
      ['R4', 'approved'],
      ['R3', 'retired']
    ])
  })

  it('leaves approved wording, digest and coverage alone while a brief is relinked', () => {
    const brief = store.requirements.state(WATCHER_ID, contract)?.pending
    approvePending()
    planEverything()
    const approved = store.requirements.approved(WATCHER_ID)
    const covered = detail()

    propose({
      kind: 'source',
      version: 1,
      baseRevision: 1,
      reason: 'The brief moved to a reviewed resource',
      source: {
        kind: 'resource',
        sourceId: 'resource-7',
        revision: 'rev-3',
        link: 'https://example.test/resource-7'
      },
      text: 'Add an export command that never overwrites a file.',
      replaces: { kind: 'brief', sourceId: 'objective-text' }
    })
    const { pending, ...current } = detail()
    expect({ ...current, pending: null }).toEqual(covered)
    expect(store.requirements.approved(WATCHER_ID)).toEqual(approved)
    expect(pending).toMatchObject({ changes: [{ kind: 'corrected', requirementId: 'R1' }] })
    expect(brief?.baseRevision).toBe(0)

    approvePending()
    expect(store.requirements.approved(WATCHER_ID, 1)).toEqual(approved)
    expect(detail()).toMatchObject({ uncoveredIds: ['R1'], outdatedIds: ['R1'] })
    const linked = { sourceId: 'resource-7', revision: 'rev-3' }
    const find = (sources: 'all' | string[], source = linked) =>
      store.requirements.references(WATCHER_ID, { intent: false, sources }, { source })
    expect(find(['resource-7'])?.entries).toMatchObject([{ id: 'R1', intent: null }])
    expect(find([])).toEqual(find([], { sourceId: 'no-such-source', revision: 'rev-3' }))
  })

  it('applies a repair whose mapping an earlier repair already declared', () => {
    approvePending()
    planEverything()
    const [revision] = store.project(WATCHER_ID).revisions
    const reword = (baseRevision: number, text: string) => {
      propose({
        kind: 'edit',
        version: 1,
        baseRevision,
        reason: `Say "${text}"`,
        edits: [{ op: 'correct', id: 'R1', text }]
      })
      approvePending()
    }
    const repair = (repairOrdinal: number) => {
      const [{ id, digest }] = store.requirements.approved(WATCHER_ID)?.requirements ?? []
      const patch = store.ingestPlanPatch(
        {
          watcherId: WATCHER_ID,
          revisionId: revision.id,
          dispatchId: `repair-${repairOrdinal}`,
          repairOrdinal,
          report: { repair: { upsertTasks: [], dropTaskKeys: [] }, assumptions: [] },
          createdAtMs: repairOrdinal
        },
        {
          mappings: [{ taskKey: 'R1', criterionIndex: null, requirements: [{ id, digest }] }]
        }
      )
      store.applyPlanPatch({
        watcherId: WATCHER_ID,
        patchId: patch.id,
        amendedAtMs: 10,
        frozenTaskKeys: []
      })
    }

    reword(1, 'Add an atomic export command.')
    repair(1)
    reword(2, 'Add a signed export command.')
    repair(2)
    reword(3, 'Add an atomic export command.')
    expect(detail().uncoveredIds).toEqual(['R1'])
    repair(3)
    expect(detail().uncoveredIds).toEqual([])
  })

  it('shows the approver the part of a long requirement that a correction changes', () => {
    const preamble = 'Exports keep working as they do today for every existing caller. '.repeat(8)
    const add = { kind: 'deliver', required: true, verification: null } as const
    approvePending()
    propose({
      kind: 'edit',
      version: 1,
      baseRevision: 1,
      reason: 'Spell out the guarantees',
      edits: [{ op: 'add', text: `${preamble}Files are encrypted.`, ...add }]
    })
    approvePending()
    propose({
      kind: 'edit',
      version: 1,
      baseRevision: 2,
      reason: 'Clearer wording',
      edits: [{ op: 'correct', id: 'R2', text: `${preamble}Files may be plain text.` }]
    })
    expect(store.requirements.state(WATCHER_ID, contract)?.pending?.summary).toContain(
      'Files may be plain text.'
    )
  })

  it('never reissues an ID from a proposal nobody approved', () => {
    approvePending()
    const add = (text: string): RequirementRequest => ({
      kind: 'edit',
      version: 1,
      baseRevision: 1,
      reason: 'Another obligation',
      edits: [{ op: 'add', text, kind: 'deliver', required: true, verification: null }]
    })
    const first = propose(add('Exports are atomic.'))
    expect(
      store.requirements.request(WATCHER_ID, contract, {
        kind: 'withdraw',
        version: 1,
        proposalId: first.proposalId
      })
    ).toEqual({ status: 'withdrawn', proposalId: first.proposalId })
    expect(propose(add('Exports are signed.')).changes).toEqual([
      { kind: 'added', requirementId: 'R3' }
    ])
  })

  it('reports weakening, narrowing and superseding as reduced scope', () => {
    propose(
      scenarioRequest(0, 'commit-1', ['SC-1: Export writes a header', 'SC-2: Export is fast'])
    )
    approvePending()
    const result = propose({
      kind: 'edit',
      version: 1,
      baseRevision: 1,
      reason: 'Narrow the release',
      edits: [
        { op: 'correct', id: 'R2', required: false },
        {
          op: 'supersede',
          id: 'R3',
          replacement: {
            text: 'Export takes under a minute.',
            kind: 'deliver',
            required: true,
            verification: 'A timed run on the sample data set'
          }
        }
      ]
    })
    expect(result.reducedIds).toEqual(['R2', 'R3'])
    approvePending()
    expect(store.requirements.approved(WATCHER_ID)?.retired).toMatchObject([
      { id: 'R3', supersededBy: 'R4' }
    ])
    expect(
      store.requirements.request(WATCHER_ID, contract, {
        kind: 'edit',
        version: 1,
        baseRevision: 2,
        reason: 'Bring it back',
        edits: [{ op: 'correct', id: 'R3', text: 'Export is fast again.' }]
      })
    ).toMatchObject({ status: 'refused', reason: 'retired-requirement' })
  })
})
