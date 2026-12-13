import { mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { workstreamSchema } from '../../shared/fork-workstreams/workstream-schema'
import { runGetResult, runListResult } from '../../shared/plugins/plugin-host-api'
import { PluginPipelineRuns } from '../plugins/plugin-pipeline-runs'
import { createHarness, featureDefinition } from './pipeline-test-harness'
import { createPipelineRunRecord } from './pipeline-stage-helpers'
import { aggregateCost, PipelineHistoryStore } from './pipeline-history-store'
import { WorkstreamRecordBook } from './workstream-record-book'
import { WorkstreamStore } from './workstream-store'

const at = '2026-12-07T10:00:00.000Z'
function run(runId: string) {
  return createPipelineRunRecord({
    runId,
    definition: featureDefinition(),
    startStageId: 'brainstorm',
    oldRun: null,
    at,
    isSwitch: false
  })
}
function binding(sessionId: string) {
  return {
    sessionId,
    role: 'work' as const,
    memberKey: '/private/work',
    hostId: 'local',
    surface: 'chat' as const,
    agent: 'claude',
    model: 'sonnet',
    family: null,
    castReason: 'private',
    round: null,
    relaunchOf: null,
    taintedAsAuthor: false,
    startedAt: at,
    endedAt: null
  }
}
function fixture() {
  const harness = createHarness()
  const root = mkdtempSync(join(tmpdir(), 'history-'))
  const store = new WorkstreamStore(root)
  const record = harness.getWorkstream()
  record.oneOff = {
    workspaceKey: 'folder:docs',
    hostId: 'local',
    workspaceLabel: 'Docs',
    goal: 'private',
    startedBy: { kind: 'user' },
    startedAt: at,
    outcome: null,
    prUrl: null
  }
  record.pipelineRun = run('a')
  record.pipelineRun.stages.brainstorm!.sessions = [binding('s1')]
  workstreamSchema.parse(record)
  return {
    store,
    record,
    root,
    cleanup: () => {
      harness.cleanup()
      rmSync(root, { recursive: true, force: true })
    }
  }
}
function query(book: WorkstreamRecordBook, project = 'folder:docs') {
  return new PluginPipelineRuns(
    project,
    (p) => book.currentPipelineRuns(p),
    (p) => book.pipelineHistory(p)
  )
}
it('resolves worktree links only for the recorded member, owner host and project', async ({
  onTestFinished
}) => {
  const { store, record } = setup(onTestFinished)
  const book = new WorkstreamRecordBook(store, {})
  record.anchorRepoId = 'repo'
  const session = record.pipelineRun!.stages.brainstorm!.sessions[0]!
  session.memberKey = 'worktree:repo::/linked'
  await book.insert(record)
  const resolve = (workspaceKey: `worktree:${string}`, hostId = 'local', project = 'repo') =>
    book.resolveHistorySession(
      { sessionWorkspace: async () => ({ workspaceKey, hostId }) },
      project,
      'a',
      's1'
    )
  expect(await resolve('worktree:repo::/linked')).toMatchObject({
    worktreeId: 'repo::/linked',
    sessionId: 's1'
  })
  expect(await resolve('worktree:repo::/other')).toBeNull()
  expect(await resolve('worktree:repo::/linked', 'peer')).toBeNull()
  expect(await resolve('worktree:repo::/linked', 'local', 'other')).toBeNull()
})

it('records retries before replacement, survives archival and resumes after an interrupted acknowledgment', async ({
  onTestFinished
}) => {
  const { store, record } = setup(onTestFinished)
  const book = new WorkstreamRecordBook(store, {})
  await book.insert(record)
  const snapshot = query(book).get({ runId: 'a' }).run.definition
  for (const attempt of [1, 2]) {
    await book.mutate(record.id, (draft) => {
      const stage = draft.pipelineRun!.stages.brainstorm!
      stage.attempts = attempt
      stage.gateResults = [
        {
          memberKey: 'private',
          hostId: 'local',
          status: 'failed',
          reason: 'member-changed',
          summary: 'private',
          outputTail: '/private/output KEY=private 2 failed'
        }
      ]
    })
  }
  await book.mutate(record.id, (d) => {
    d.pipelineRun = run('b')
  })
  await book.mutate(record.id, (d) => {
    d.archivedAt = at
    d.oneOff!.outcome = 'stopped'
  })
  const restarted = new WorkstreamRecordBook(store, {})
  await restarted.serialize(record.id, async () => {})
  const reader = query(restarted)
  const page = runListResult.parse(reader.list({ limit: 1 }))
  expect(page.runs[0]).toMatchObject({
    runId: 'a',
    status: 'stopped',
    definition: snapshot,
    coverage: 'complete'
  })
  expect(reader.list({ limit: 1, cursor: page.cursor! }).runs[0]).toMatchObject({
    runId: 'b',
    archivedAt: at
  })
  expect(() => reader.list({ limit: 1, cursor: page.cursor!, status: 'stopped' })).toThrow(
    'cursor_expired'
  )
  const result = runGetResult.parse(reader.get({ runId: 'a' }))
  expect(result.stages[0]?.checks?.map((c) => c.attempt)).toEqual([1, 2])
  expect(result.stages[0]?.checks?.[0]?.diagnostic).toContain('2 failed')
  expect(JSON.stringify(result)).not.toContain('private')
  expect(query(restarted, 'other').list({ limit: 5 }).runs).toEqual([])
})
it('retains an offline outbox, refuses destructive changes and deduplicates replay after sink commit', async ({
  onTestFinished
}) => {
  const { store, root, record } = setup(onTestFinished)
  const blocked = join(root, 'history')
  writeFileSync(blocked, 'offline')
  const book = new WorkstreamRecordBook(store, {})
  await book.insert(record)
  expect(query(book).list({ limit: 1 }).coverage).toBe('degraded')
  await expect(
    book.mutate(record.id, (d) => {
      d.pipelineRun = run('b')
    })
  ).rejects.toThrow('history')
  await expect(book.remove(record.id)).rejects.toThrow('history')
  unlinkSync(blocked)
  const pending = store.loadAll()[0]!
  expect(pending.pipelineHistory?.pending).toHaveLength(1)
  expect(new PipelineHistoryStore(root, 'local').drain(pending)).toBe(true)
  const restarted = new WorkstreamRecordBook(store, {})
  await restarted.serialize(record.id, async () => {})
  expect(store.loadAll()[0]?.pipelineHistory?.pending).toEqual([])
  expect(query(restarted).list({ limit: 10 }).runs).toHaveLength(1)
  expect(query(restarted).get({ runId: 'a' }).stages[0]?.sessions).toHaveLength(1)
})
it('backfills only surviving stages and preserves session high-water marks, corrections and missing usage', async ({
  onTestFinished
}) => {
  const { store, root, record } = setup(onTestFinished)
  record.pipelineRun!.stages.brainstorm!.sessions.push(binding('s2'))
  await store.save(record)
  const book = new WorkstreamRecordBook(store, {})
  await book.serialize(record.id, async () => {})
  const sink = new PipelineHistoryStore(root, 'local')
  const sample = (sampleId: string, micros: number, revision = 1) => ({
    sampleId,
    micros,
    revision,
    currency: 'USD',
    quality: 'reported' as const,
    capturedAt: Date.parse(at) + revision
  })
  const collect = () =>
    sink.capture('folder:docs', record.id, async (id) =>
      id === 's1'
        ? [sample('a', 120000), sample('a', 120000), sample('b', 120000), sample('c', 170000)]
        : [sample('d', 30000)]
    )
  expect(await collect()).toBe(true)
  expect(await collect()).toBe(false)
  expect(query(book).get({ runId: 'a' }).run).toMatchObject({
    coverage: 'partial',
    cost: { micros: '200000', quality: 'reported' }
  })
  await book.mutate(record.id, (d) => {
    d.pipelineRun!.stages.brainstorm!.sessions.push(binding('s3'))
  })
  expect(
    query(new WorkstreamRecordBook(store, {})).get({ runId: 'a' }).stages[0]?.cost
  ).toMatchObject({ micros: '200000', quality: 'partial' })
  await sink.capture('folder:docs', record.id, async (id) =>
    id === 's2' ? [sample('d', 20000, 2)] : []
  )
  expect(query(book).get({ runId: 'a' }).run.cost?.micros).toBe('190000')
  expect(
    aggregateCost(
      ['USD', 'EUR'].map((currency) => ({ currency, micros: '100', quality: 'estimated' }))
    ).micros
  ).toBeNull()
})
function setup(onTestFinished: (cleanup: () => void) => void) {
  const data = fixture()
  onTestFinished(data.cleanup)
  return data
}
