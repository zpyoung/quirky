import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { behaviorPlan } from '../../plugins/evaluations/src/contracts/behavior-comparison-fixture'
import {
  openDatasetFixture,
  smallCase
} from '../../plugins/evaluations/src/contracts/dataset-fixture'
import { openComparisonFixture } from '../../plugins/evaluations/src/contracts/reviewer-comparison-fixture'
import { EvaluatorVault } from '../../plugins/evaluations/src/dataset/evaluator-vault'
import { deleteUnreadableCases } from '../../plugins/evaluations/src/dataset/unreadable-case-deletion'
import {
  openAttemptFolders,
  openFolders,
  takeResult
} from '../../plugins/evaluations/src/experiments/attempt-folders'
import {
  recordedOrdinals,
  recordedStore,
  type RecordedStore
} from '../../plugins/evaluations/src/experiments/attempt-recording'
import { statement } from '../../plugins/evaluations/src/experiments/recorded-experiment.fixture'
import {
  LOOP_PAIRED_RUN,
  loopFindWork,
  loopPairedRunSchema
} from '../../plugins/evaluations/src/loops/loop-paired-run'
import { StoredLoops } from '../../plugins/evaluations/src/loops/loop-store'
import { ANALYSIS_KIND } from '../../plugins/evaluations/src/proposals/analysis-record'
import { listFindings } from '../../plugins/evaluations/src/proposals/proposal-agent-views'
import {
  applyProposalCommand,
  decideProposal
} from '../../plugins/evaluations/src/proposals/proposal-commands'
import { OWNER } from '../../plugins/evaluations/src/proposals/proposal-fixtures'
import {
  loadProposal,
  proposalDigest,
  proposalKey,
  saveProposal
} from '../../plugins/evaluations/src/proposals/proposal-store'
import { listProposals } from '../../plugins/evaluations/src/proposals/proposal-views'
import { awaitedWork, checkId } from '../../plugins/evaluations/src/search/check-attempts'
import { MANUAL_SEARCH, searchState } from '../../plugins/evaluations/src/search/manual-search'
import { BASELINE_ATTEMPT_ID } from '../../plugins/evaluations/src/search/search-score'
import { EvaluationsDb } from '../../plugins/evaluations/src/store/evaluations-db'
import {
  addDevelopmentCases,
  draftChange,
  startApprovedChange
} from './helpers/evaluations-started-change'

const PROJECT = 'project:shop'
const FAMILIES = Array.from({ length: 24 }, (_, index) => `family-${index}`.replace('-', ''))
const SECOND = 'proposal-second'

let directory: string
let db: EvaluationsDb
let store: RecordedStore
let searchId: string

const proposals = () => listProposals(store.records, PROJECT, {}).items.map(({ id }) => id)
const searches = () => [
  ...store.records.openStates(PROJECT, MANUAL_SEARCH),
  ...store.records.closedStates(PROJECT, MANUAL_SEARCH)
]

function firstProposal() {
  const key = proposalKey(PROJECT, proposals()[0])
  const stored = loadProposal(store.records, key)
  if (!stored) {
    throw new Error('Expected a proposal')
  }
  return { key, ...stored }
}

function approve() {
  const now = Date.now()
  const drafted = firstProposal()
  const submitted = applyProposalCommand(
    store.records,
    drafted.key,
    { operationId: 'submit', expectedRevision: drafted.revision, command: { type: 'submit' } },
    { actor: OWNER, facts: { currentParent: null, searchAvailable: true }, now }
  )
  expect(submitted).toMatchObject({ ok: true })
  const { key, proposal, revision } = firstProposal()
  const shownDigest = proposalDigest(proposal)
  const budgetMicros = proposal.spendLimitMicros
  const decided = decideProposal(
    store.records,
    key,
    {
      operationId: 'authorize',
      expectedRevision: revision,
      decision: { type: 'authorize', shownDigest, budgetMicros }
    },
    { actor: { kind: 'user', id: OWNER.id }, via: 'desktop-panel', decidedAt: now },
    now
  )
  expect(decided).toMatchObject({ ok: true })
}

/** A public search that an approved idea started, with one attempt's result and an open folder. */
beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'evaluations-unreadable-'))
  db = new EvaluationsDb(directory)
  const fixture = await openDatasetFixture(db, PROJECT)
  store = recordedStore(fixture)
  addDevelopmentCases(store, fixture.admit, FAMILIES)
  await draftChange(store)
  approve()
  await startApprovedChange(store)
  searchId = searches()[0].stateId
  const check = checkId(searchId, BASELINE_ATTEMPT_ID)
  await openAttemptFolders(store, check, 0, awaitedWork)
  const [{ workspaceId, path }] = openFolders(store, check)
  writeFileSync(join(path ?? '', 'answer.js'), 'export const family0 = () => 1\n')
  await takeResult(store, workspaceId, statement(), OWNER, awaitedWork)
  await openAttemptFolders(store, check, 0, awaitedWork)
})
afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

/** As if it had been saved again while a private case was stored. */
function seal(kind: string, stateId: string) {
  const { changes } = db.db
    .prepare(
      `UPDATE evaluation_states SET state_json = '{"kind":"sealed"}'
       WHERE project_key = ? AND kind = ? AND state_id = ?`
    )
    .run(PROJECT, kind, stateId)
  expect(changes).toBe(1)
}
const deleteUnreadable = async () =>
  deleteUnreadableCases(db, await EvaluatorVault.open(undefined, true))

const recorded = () => recordedOrdinals(store, checkId(searchId, BASELINE_ATTEMPT_ID)).size

/** Another idea, which nobody has started. */
function addSecond() {
  const { proposal } = firstProposal()
  const createdAt = proposal.createdAt + 1
  const second = { ...proposal, id: SECOND, status: 'draft' as const, createdAt }
  store.records.transaction(() => saveProposal(store.records, PROJECT, second, createdAt))
  return proposal.id
}

it('keeps a readable search with its attempts, and lists the ideas that are left', async () => {
  const first = addSecond()
  seal('proposal', SECOND)
  seal('catalog', 'proposals')

  expect(await deleteUnreadable()).toEqual([])
  expect(proposals()).toEqual([first])
  expect(searches()).toHaveLength(1)
  expect(recorded()).toBe(1)
  expect(openFolders(store)).toHaveLength(1)
  expect(listFindings(store.records, PROJECT, {}).matching).toBeGreaterThan(0)
})

it('deletes all of a search that can’t be read in part, and the idea that waits for it', async () => {
  addSecond()
  const [{ workspaceId }] = openFolders(store)
  expect(recorded()).toBe(1)
  seal(MANUAL_SEARCH, searchId)

  expect(await deleteUnreadable()).toContain(workspaceId)
  expect(searches()).toEqual([])
  expect(searchState(store, searchId)).toBeNull()
  expect(recorded()).toBe(0)
  expect(openFolders(store)).toEqual([])
  expect(proposals()).toEqual([SECOND])
})

it('deletes the other analyses of a project with their list', async () => {
  const analyses = () => store.records.closedStates(PROJECT, ANALYSIS_KIND)
  expect(analyses()).toHaveLength(1)
  seal('catalog', 'analyses')
  await deleteUnreadable()
  expect(analyses()).toEqual([])
  expect(listFindings(store.records, PROJECT, {})).toMatchObject({ matching: 0, analysisId: null })
  expect(proposals()).toHaveLength(1)
})

it('deletes behaviour records with their comparison, so a later case can still be withdrawn', async () => {
  const lost = await openComparisonFixture([[smallCase('sum', 'defect', 3), 'development']])
  try {
    lost.approve(behaviorPlan([smallCase('sum', 'defect', 3)]))
    const left = () => lost.db.db.prepare('SELECT 1 FROM reviewer_records').all()
    expect(left()).toHaveLength(1)
    deleteUnreadableCases(lost.db, await EvaluatorVault.open(undefined, true))
    expect(left()).toEqual([])

    const later = await openDatasetFixture(lost.db, lost.cases.projectKey)
    const caseKey = later.admit(smallCase('list', 'clean-control'))
    later.cases.withdraw(caseKey, 'owner', 'It names a customer.')
    expect(later.cases.get(caseKey).status).toBe('withdrawn')
  } finally {
    lost.db.close()
  }
})

it('deletes a loop’s paired run with the private cases that it compares', async () => {
  const projectKey = 'project:lost'
  const lost = await openDatasetFixture(db, projectKey)
  const caseKey = lost.admit(smallCase('sum', 'defect', 3))
  const { freezeId } = lost.partitions.freeze({ sum: 'validation' }, 'owner')
  const subjects = { baseline: 'a'.repeat(64), candidate: 'b'.repeat(64) }
  const { experimentId } = lost.experiments.register(
    freezeId,
    'shortlist',
    [subjects.candidate],
    subjects.baseline
  )
  const [{ taskId }] = lost.experiments.evaluatorTasks(experimentId)
  const arm = (armId: 'baseline' | 'candidate') => ({
    armId,
    policyDigest: subjects[armId],
    subject: subjects[armId],
    setup: armId,
    steps: [],
    policy: {
      preset: 'until-done',
      sessionPolicy: 'fresh',
      handoff: null,
      advice: null,
      pacing: 'on-idle',
      asksBeforeNext: false,
      agents: null,
      race: null,
      checkpointRecovery: null,
      limits: []
    }
  })
  const run = loopPairedRunSchema.parse({
    version: 1,
    kind: LOOP_PAIRED_RUN,
    isActive: false,
    runId: 'looprun-lost',
    projectKey,
    candidateDigest: 'c'.repeat(64),
    cohort: { projectKey, taskClass: 'review', risk: 'low' },
    arms: { baseline: arm('baseline'), candidate: arm('candidate') },
    datasetExperimentId: experimentId,
    freezeId,
    cases: [{ caseKey, revision: 1, digest: 'd'.repeat(64), taskId }],
    limits: {
      currency: 'USD',
      costMicros: 1,
      activeMs: 1,
      trialTimeoutMs: 1,
      maximumRepairs: 0
    },
    minimumUnits: 1,
    approvalExpiresAt: 2,
    createdAt: 1
  })
  const loops = new StoredLoops(db, projectKey)
  loops.savePairedRun(run, 1)
  const lostStore = recordedStore(lost)
  await openAttemptFolders(
    lostStore,
    run.runId,
    0,
    loopFindWork(run, () => false)
  )
  const [{ workspaceId }] = openFolders(lostStore, run.runId)

  expect(await deleteUnreadable()).toContain(workspaceId)
  expect(loops.pairedRuns()).toEqual([])
  expect(openFolders(lostStore, run.runId)).toEqual([])
  expect(openFolders(store)).toHaveLength(1)
})
