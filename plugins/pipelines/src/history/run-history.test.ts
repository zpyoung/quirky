import { describe, expect, it } from 'vitest'
import { PipelinesDb } from '../store/pipelines-db'
import { redactDiagnostic, rollupUsageCosts, RunHistoryStore } from './run-history'

describe('RunHistoryStore (#1017 history, redaction, cost attribution)', () => {
  it('redacts secrets in diagnostics and rolls up incremental session costs without double counting', () => {
    const clean = redactDiagnostic(
      'Authorization: Bearer abcdef1234567890xyz token=supersecret123 ghp_1234567890abcdefghij1234'
    )
    expect(clean).not.toContain('abcdef1234567890xyz')
    expect(clean).not.toContain('supersecret123')
    expect(clean).not.toContain('ghp_1234567890abcdefghij1234')
    expect(clean).toContain('[REDACTED]')

    // High-water mark prevents double counting cumulative session totals across turns.
    const cost = rollupUsageCosts([
      {
        sample_id: 's1',
        session_id: 'sess-1',
        run_id: 'run-1',
        stage_id: 'impl',
        revision: 1,
        captured_at: 1000,
        micros: '1000',
        currency: 'USD',
        quality: 'reported'
      },
      {
        sample_id: 's2',
        session_id: 'sess-1',
        run_id: 'run-1',
        stage_id: 'impl',
        revision: 2,
        captured_at: 2000,
        micros: '2500',
        currency: 'USD',
        quality: 'reported'
      },
      {
        sample_id: 's3',
        session_id: 'sess-2',
        run_id: 'run-1',
        stage_id: 'review',
        revision: 1,
        captured_at: 3000,
        micros: '500',
        currency: 'USD',
        quality: 'reported'
      }
    ])
    expect(cost).toEqual({ currency: 'USD', micros: '3000', quality: 'reported' })

    // Unavailable distinguishes unknown from zero.
    expect(rollupUsageCosts([])).toEqual({
      currency: null,
      micros: null,
      quality: 'unavailable'
    })
  })

  it('reconciles late usage after completion and serves paged history + change cursors', () => {
    const db = new PipelinesDb(':memory:', { inMemory: true })
    const history = new RunHistoryStore(db)
    const project = 'project:p1'

    db.db
      .prepare(
        `INSERT INTO runs(
           project_key, run_id, scope_id, pipeline_id, pipeline_name,
           definition_revision, definition_digest, definition_json, one_off, one_off_json,
           status, current_stage_id, revision, scope_epoch, membership_revision,
           lease_json, state_json, started_at, updated_at, finished_at, archived_at
         ) VALUES (?, ?, ?, ?, ?, 1, ?, '{}', 0, NULL, 'completed', NULL, 2, 1, 1, NULL, '{}', ?, ?, ?, NULL)`
      )
      .run(
        project,
        'run_1',
        'ws_1',
        'feature',
        'Feature',
        'a'.repeat(64),
        '2026-12-14T00:00:00.000Z',
        '2026-12-14T00:05:00.000Z',
        '2026-12-14T00:05:00.000Z'
      )

    history.upsertStageHistory(project, 'run_1', {
      stageId: 'implement',
      ordinal: 0,
      name: 'Implement',
      status: 'passed',
      attempts: 1,
      round: 0,
      openedAt: '2026-12-14T00:00:00.000Z',
      finishedAt: '2026-12-14T00:05:00.000Z',
      gates: ['tests-pass:verified'],
      checks: [
        {
          memberKey: 'repo-a',
          outcome: 'verified',
          attempt: 1,
          round: 0,
          at: '2026-12-14T00:04:00.000Z',
          diagnostic: 'PASS with token=secretvalue999'
        }
      ],
      sessions: [
        {
          sessionId: 'sess_1',
          memberKey: 'repo-a',
          role: 'work',
          attempt: 1,
          round: 0,
          agent: 'claude',
          model: 'sonnet',
          startedAt: '2026-12-14T00:00:00.000Z',
          endedAt: '2026-12-14T00:05:00.000Z',
          outcome: 'completed'
        }
      ],
      decisions: []
    })
    history.appendRunEvent(project, 'run_1', 2, 'completed', '2026-12-14T00:05:00.000Z')

    // Late usage arrives after run is already completed; idempotent re-ingestion deduplicates.
    const lateSample = {
      sampleId: 'u_1',
      cursor: 'u_1',
      sessionId: 'sess_1',
      projectKey: project,
      workspaceId: 'worktree:wt-1',
      agent: 'claude',
      model: 'sonnet',
      revision: 1,
      capturedAt: Date.parse('2026-12-14T00:02:00.000Z'),
      micros: '4500',
      currency: 'USD',
      quality: 'reported' as const
    }
    history.ingestUsageSamples(project, [lateSample])
    history.ingestUsageSamples(project, [lateSample])

    const detail = history.getRunDetail(project, 'run_1')!
    expect(detail.run.cost).toEqual({ currency: 'USD', micros: '4500', quality: 'reported' })
    expect(detail.stages[0]!.checks[0]!.diagnostic).not.toContain('secretvalue999')
    expect(history.listRuns(project).runs).toHaveLength(1)
    expect(history.listRunChanges(project).events).toHaveLength(1)
    db.close()
  })
})
