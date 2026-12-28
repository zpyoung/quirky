import { describe, expect, it } from 'vitest'
import { PipelinesDb } from '../store/pipelines-db'
import { RunHistoryStore } from './run-history'

const PROJECT = 'project:p1'

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('missing fixture value')
  }
  return value
}

type RunSeed = {
  runId: string
  scopeId: string
  oneOff: boolean
  workspaceId?: string
  status: 'running' | 'completed' | 'stopped'
  updatedMs: number
}

function historyWithRuns(runs: RunSeed[]): RunHistoryStore {
  const db = new PipelinesDb(':memory:', { inMemory: true })
  const history = new RunHistoryStore(db)
  for (const run of runs) {
    const at = new Date(run.updatedMs).toISOString()
    db.db
      .prepare(
        `INSERT INTO runs(
           project_key, run_id, scope_id, pipeline_id, pipeline_name,
           definition_revision, definition_digest, definition_json, one_off, one_off_json,
           status, current_stage_id, revision, scope_epoch, membership_revision,
           lease_json, state_json, started_at, updated_at, finished_at, archived_at
         ) VALUES (?, ?, ?, 'feature', 'Feature', 1, ?, '{}', ?, ?, ?, NULL, 2, 1, 1, NULL, '{}', ?, ?, NULL, NULL)`
      )
      .run(
        PROJECT,
        run.runId,
        run.scopeId,
        'a'.repeat(64),
        run.oneOff ? 1 : 0,
        run.workspaceId ? JSON.stringify({ workspaceId: run.workspaceId, hostId: 'host_1' }) : null,
        run.status,
        at,
        at
      )
  }
  return history
}

function seeded(): RunHistoryStore {
  return historyWithRuns([
    {
      runId: 'run_a2',
      scopeId: 'scope_a',
      oneOff: true,
      workspaceId: 'ws_a',
      status: 'completed',
      updatedMs: 3000
    },
    { runId: 'run_scoped', scopeId: 'ws_a', oneOff: false, status: 'running', updatedMs: 2500 },
    {
      runId: 'run_b1',
      scopeId: 'scope_b',
      oneOff: true,
      workspaceId: 'ws_b',
      status: 'stopped',
      updatedMs: 2000
    },
    {
      runId: 'run_a1',
      scopeId: 'scope_a',
      oneOff: true,
      workspaceId: 'ws_a',
      status: 'stopped',
      updatedMs: 1000
    }
  ])
}

describe('RunHistoryStore.listRuns workspace filter', () => {
  it('shows only the asked workspace one-off runs, newest first', () => {
    const page = seeded().listRuns(PROJECT, { workspaceId: 'ws_a' })
    expect(page.runs.map((run) => run.runId)).toEqual(['run_a2', 'run_a1'])
    expect(page.cursor).toBeNull()
  })

  it('pages through one workspace with a cursor', () => {
    const history = seeded()
    const first = history.listRuns(PROJECT, { workspaceId: 'ws_a', limit: 1 })
    expect(first.runs.map((run) => run.runId)).toEqual(['run_a2'])
    expect(first.cursor).toBe('run_a2')
    const second = history.listRuns(PROJECT, {
      workspaceId: 'ws_a',
      limit: 1,
      cursor: must(first.cursor)
    })
    expect(second.runs.map((run) => run.runId)).toEqual(['run_a1'])
    expect(second.cursor).toBeNull()
  })

  it('composes with the status filter', () => {
    const page = seeded().listRuns(PROJECT, { workspaceId: 'ws_a', status: 'stopped' })
    expect(page.runs.map((run) => run.runId)).toEqual(['run_a1'])
  })

  it('returns nothing for a workspace with no runs', () => {
    expect(seeded().listRuns(PROJECT, { workspaceId: 'ws_none' }).runs).toEqual([])
  })

  it('leaves the unfiltered project listing unchanged', () => {
    const page = seeded().listRuns(PROJECT, {})
    expect(page.runs.map((run) => run.runId)).toEqual(['run_a2', 'run_scoped', 'run_b1', 'run_a1'])
  })
})
