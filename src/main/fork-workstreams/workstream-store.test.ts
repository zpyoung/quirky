import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { WorkstreamStore } from './workstream-store'

function workstream(id: string, overrides: Partial<Workstream> = {}): Workstream {
  return {
    id,
    schemaVersion: 1,
    name: 'Checkout tax',
    slug: 'checkout-tax',
    ownerHostId: 'local',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'you/checkout-tax',
    settings: { workerCap: 4, defaultWorkerAgent: null },
    home: { hostId: 'local', workspaceKey: 'folder:f1', folderPath: '/w/checkout-tax' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 'claude_abc12345',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run_1',
    members: [],
    todos: [],
    activity: [],
    ...overrides
  }
}

describe('WorkstreamStore', () => {
  let root: string
  let directory: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'workstream-store-'))
    directory = join(root, 'workstreams')
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('reloads what it saved, one file per workstream', async () => {
    const store = new WorkstreamStore(directory)
    const first = workstream('ws_A')
    const second = workstream('ws_B', { name: 'Webhook retries' })
    await store.save(first)
    await store.save(second)

    const reloaded = new WorkstreamStore(directory).loadAll()

    expect(readdirSync(directory).toSorted()).toEqual(['ws_A.json', 'ws_B.json'])
    const withSchemaDefaults = (saved: Workstream): Workstream => ({
      ...saved,
      settings: {
        ...saved.settings,
        liaisonEnabled: false,
        autoApproveWorkerStarts: false,
        markReadyAfterQa: false
      },
      liaison: null,
      decisions: [],
      rules: [],
      liaisonSummaries: [],
      liaisonSummarySeenVersion: 0,
      lastOrchestratorReportAt: null,
      anchorRepoId: null,
      authorship: {},
      authorshipTrackedSince: null,
      pipelineRun: null,
      oneOff: null
    })
    expect(reloaded.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual([
      withSchemaDefaults(first),
      withSchemaDefaults(second)
    ])
  })

  it('returns nothing when the directory does not exist yet', () => {
    expect(new WorkstreamStore(directory).loadAll()).toEqual([])
  })

  it('sets a malformed file aside without blocking the others', async () => {
    const store = new WorkstreamStore(directory, () => 1234)
    await store.save(workstream('ws_GOOD'))
    writeFileSync(join(directory, 'ws_BROKEN.json'), '{ not json')
    writeFileSync(join(directory, 'ws_WRONG.json'), JSON.stringify({ id: 'ws_WRONG' }))

    const loaded = store.loadAll()

    expect(loaded.map((record) => record.id)).toEqual(['ws_GOOD'])
    expect(readdirSync(directory).toSorted()).toEqual([
      'ws_BROKEN.json.corrupt-1234',
      'ws_GOOD.json',
      'ws_WRONG.json.corrupt-1234'
    ])
  })

  it('keeps fields a newer build wrote when an older build rewrites the record', async () => {
    const store = new WorkstreamStore(directory)
    await store.save(workstream('ws_NEW'))
    const path = store.pathFor('ws_NEW')
    const onDisk: Record<string, unknown> = JSON.parse(readFileSync(path, 'utf8'))
    writeFileSync(path, JSON.stringify({ ...onDisk, futureField: { kept: true } }))

    const [loaded] = store.loadAll()
    expect(loaded).toMatchObject({ futureField: { kept: true } })
    await store.save(loaded)

    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ futureField: { kept: true } })
  })

  it('cuts the activity log to its cap so the file always reloads', async () => {
    const store = new WorkstreamStore(directory)
    const activity = Array.from({ length: 520 }, (_, index) => ({
      at: '2026-12-01T00:00:00.000Z',
      kind: 'milestone' as const,
      summary: `entry ${index}`,
      subject: null
    }))
    await store.save(workstream('ws_BUSY', { activity }))

    const [loaded] = store.loadAll()

    expect(loaded.activity).toHaveLength(500)
    expect(loaded.activity[0].summary).toBe('entry 20')
    expect(readdirSync(directory)).toEqual(['ws_BUSY.json'])
  })
})
