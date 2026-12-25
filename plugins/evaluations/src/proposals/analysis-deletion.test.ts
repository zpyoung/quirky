import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { z } from 'zod'
import { fixtureRun } from '../contracts/run-history-fixture'
import { EvaluationsDb } from '../store/evaluations-db'
import { RunObservations } from '../store/run-observations'
import evaluations from '../worker'
import { advanceAnalysis, startAnalysis } from './analysis-run'
import { listFindings } from './proposal-agent-views'
import { AS_OF, harmfulRuns, snapshotOf } from './proposal-fixtures'
import { accepted, analysisStart, PROJECT, StoredProposals } from './stored-proposals.fixture'

const OTHER = 'project-2'
const { contributes } = z
  .object({ contributes: z.object({ commands: z.array(z.object({ id: z.string() })) }) })
  .parse(JSON.parse(readFileSync(resolve(import.meta.dirname, '../../quirky-plugin.json'), 'utf8')))

let profile: string
let store: StoredProposals
let runs: RunObservations
let invoke: Awaited<ReturnType<typeof preparePlugin>>
let context: Context

beforeEach(async () => {
  profile = mkdtempSync(join(tmpdir(), 'evaluations-deletion-'))
  store = new StoredProposals(new EvaluationsDb(profile))
  runs = new RunObservations(store.db)
  context =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands need only these host capabilities.
    {
      invocation: { kind: 'desktop', subject: 'owner', projectKeys: [PROJECT] },
      profile: { directory: async () => ({ path: profile, generation: 'current' }) },
      projects: { catalog: async () => ({ approved: [PROJECT], projects: [], folders: [] }) },
      secrets: { get: async () => ({ value: null }), set: async () => ({ ok: true }) }
    } as unknown as Context
  invoke = await preparePlugin(
    evaluations,
    contributes.commands.map(({ id }) => id),
    ['pullRequest.observed']
  )
})
afterEach(() => {
  evaluations.dispose?.()
  store.db.close()
  rmSync(profile, { recursive: true, force: true })
})

function analyze(projectKey: string) {
  const observed = harmfulRuns().map((run) => ({ ...run, cohort: { ...run.cohort, projectKey } }))
  const start = analysisStart({ projectKey })
  const { key } = accepted(startAnalysis(store.records, start, snapshotOf(observed), AS_OF))
  advanceAnalysis(store.records, key, { now: () => AS_OF, deadline: Infinity })
}
const deleteStoredRuns = () =>
  invoke('panel.action', context, { projectKey: PROJECT, action: 'delete' })
const findings = (projectKey: string) => listFindings(store.records, projectKey, {}).items.length
const rowsOf = (projectKey: string): number =>
  ['evaluation_documents', 'evaluation_states'].reduce(
    (count, table) =>
      count +
      store.db.db.prepare(`SELECT 1 FROM ${table} WHERE project_key = ?`).all(projectKey).length,
    0
  )

it('deletes everything that an analysis stored, and only in this project', async () => {
  analyze(PROJECT)
  analyze(OTHER)
  const others = rowsOf(OTHER)
  expect(findings(PROJECT)).toBeGreaterThan(0)

  await deleteStoredRuns()
  expect(rowsOf(PROJECT)).toBe(0)
  expect(listFindings(store.records, PROJECT, {})).toMatchObject({ items: [], analysisId: null })
  expect(rowsOf(OTHER)).toBe(others)
})

it('keeps what people decided or tested', async () => {
  accepted(store.draft())
  const { experimentId } = z
    .object({ experimentId: z.string() })
    .parse(await invoke('experiments.act', context, { projectKey: PROJECT, action: 'add-sample' }))
  const { proposal } = store

  await deleteStoredRuns()
  expect(findings(PROJECT)).toBe(0)
  expect(store.proposal).toEqual(proposal)
  expect(
    await invoke('experiments.read', context, { projectKey: PROJECT, view: 'list' })
  ).toMatchObject({ experiments: [{ experimentId }] })
}, 60_000)

it('keeps the runs when it can’t delete what was made from them', async () => {
  runs.commitRuns(PROJECT, [fixtureRun('run-1')])
  analyze(PROJECT)
  const found = findings(PROJECT)
  store.db.db.exec(`CREATE TRIGGER disk_full BEFORE DELETE ON evaluation_documents
    BEGIN SELECT RAISE(ABORT, 'disk_full'); END`)

  await expect(deleteStoredRuns()).rejects.toThrow('disk_full')
  expect(runs.runs(PROJECT)).toHaveLength(1)
  expect(findings(PROJECT)).toBe(found)

  store.db.db.exec('DROP TRIGGER disk_full')
  await deleteStoredRuns()
  expect(runs.runs(PROJECT)).toEqual([])
  expect(findings(PROJECT)).toBe(0)
})
