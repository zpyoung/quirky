import type { AgentUsageSample } from '@quirky/plugin-sdk'
import { describe, expect, it } from 'vitest'
import { PipelinesDb } from '../store/pipelines-db'
import { RunHistoryStore } from './run-history'
import { redactDiagnostic, usageSessionKeys } from './usage-cost-rollup'

const PROJECT = 'project:p1'

function projectWithRuns(runIds: string[]) {
  const db = new PipelinesDb(':memory:', { inMemory: true })
  const history = new RunHistoryStore(db)
  const at = (ms: number) => new Date(ms).toISOString()
  for (const runId of runIds) {
    db.db
      .prepare(
        `INSERT INTO runs(
           project_key, run_id, scope_id, pipeline_id, pipeline_name,
           definition_revision, definition_digest, definition_json, one_off, one_off_json,
           status, current_stage_id, revision, scope_epoch, membership_revision,
           lease_json, state_json, started_at, updated_at, finished_at, archived_at
         ) VALUES (?, ?, 'ws_1', 'feature', 'Feature', 1, ?, '{}', 0, NULL, 'stopped', NULL, 2, 1, 1, NULL, '{}', ?, ?, NULL, NULL)`
      )
      .run(PROJECT, runId, 'a'.repeat(64), at(0), at(0))
  }
  let ordinal = 0
  return {
    history,
    add: (runId: string, stageId: string, sessions: [id: string, startedMs: number][]) =>
      history.upsertStageHistory(PROJECT, runId, {
        stageId,
        ordinal: ordinal++,
        name: stageId,
        status: 'passed',
        attempts: 1,
        round: 0,
        openedAt: null,
        finishedAt: null,
        gates: [],
        checks: [],
        decisions: [],
        sessions: sessions.map(([sessionId, startedMs]) => ({
          sessionId,
          memberKey: 'repo-a',
          role: 'work',
          attempt: 1,
          round: 0,
          agent: 'claude',
          model: null,
          startedAt: at(startedMs),
          endedAt: null,
          outcome: 'running'
        }))
      }),
    usage: (
      sampleId: string,
      sessionId: string,
      capturedAt: number,
      micros: string,
      extra: Partial<AgentUsageSample> = {}
    ) =>
      history.usage.save(PROJECT, [
        {
          sampleId,
          cursor: sampleId,
          sessionId,
          projectKey: PROJECT,
          workspaceId: null,
          agent: 'claude',
          model: null,
          revision: 1,
          capturedAt,
          micros,
          currency: 'USD',
          quality: 'reported',
          ...extra
        }
      ])
  }
}

describe('RunHistoryStore (#1017 history, redaction, cost attribution)', () => {
  it('redacts secrets from saved diagnostics, whatever names or wraps them', () => {
    const secrets = [
      'abcdef1234567890xyz',
      'supersecret123',
      'ghp_1234567890abcdefghij1234',
      'hunter2222',
      'json-secret-1',
      'url-secret-1',
      'pass phrase, with spaces',
      'url-token-1',
      'scheme-token-1',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl',
      'key-body-1'
    ]
    const clean = redactDiagnostic(
      [
        'FAIL cart.test.ts',
        'Authorization: Bearer abcdef1234567890xyz token=supersecret123 ghp_1234567890abcdefghij1234',
        'DB_PASSWORD=hunter2222 {"access_token": "json-secret-1"} https://ci:url-secret-1@host/repo',
        'password: "pass phrase, with spaces" https://url-token-1@host/repo',
        'Authorization: token scheme-token-1 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl',
        '-----BEGIN PRIVATE KEY-----\nkey-body-1\n-----END PRIVATE KEY-----'
      ].join('\n')
    )
    expect(secrets.filter((secret) => clean.includes(secret))).toEqual([])
    expect(clean).toContain('FAIL cart.test.ts')
    expect(clean).toContain('[REDACTED]')
  })

  it('counts a session resumed in a later stage and run once, and says when usage is missing', () => {
    const { history, add, usage } = projectWithRuns(['run_1', 'run_2'])
    add('run_1', 'implement', [['sess_1', 0]])
    add('run_1', 'review', [
      ['sess_1', 10],
      ['sess_2', 10]
    ])
    add('run_2', 'implement', [
      ['sess_1', 20],
      ['silent', 20]
    ])
    usage('a', 'sess_1', 5, '1000')
    usage('b', 'sess_1', 15, '2500')
    usage('c', 'sess_2', 16, '500', { quality: 'estimated' })
    usage('d', 'sess_1', 25, '2600')
    usage('d', 'sess_1', 25, '9999', { revision: 0 })

    const first = history.getRunDetail(PROJECT, 'run_1')!
    expect(first.stages.map((stage) => stage.cost)).toEqual([
      { currency: 'USD', micros: '1000', quality: 'reported' },
      { currency: 'USD', micros: '2000', quality: 'estimated' }
    ])
    expect(first.run.cost).toEqual({ currency: 'USD', micros: '3000', quality: 'estimated' })

    const second = history.getRunDetail(PROJECT, 'run_2')!
    expect(second.run).toMatchObject({
      coverage: 'partial',
      cost: { currency: 'USD', micros: '100', quality: 'partial' }
    })
    expect(second.stages[0]!.sessions.map((session) => session.cost.quality)).toEqual([
      'reported',
      'unavailable'
    ])
    expect(new Map(history.listRuns(PROJECT).runs.map((run) => [run.runId, run.cost]))).toEqual(
      new Map([
        ['run_1', first.run.cost],
        ['run_2', second.run.cost]
      ])
    )
  })

  it('counts a session once after its repository moves to another project', () => {
    const { history, add, usage } = projectWithRuns(['run_1'])
    const moved = 'project:p2'
    const reportedAs = (projectKey: string) => usageSessionKeys('sess_1', [projectKey])[1]!
    add('run_1', 'implement', [['sess_1', 0]])
    usage('old', reportedAs(PROJECT), 5, '1000')
    history.usage.save(
      moved,
      [
        { sampleId: 'new-1', capturedAt: 5, micros: '1000' },
        { sampleId: 'new-2', capturedAt: 9, micros: '1500' }
      ].map((sample) => ({
        ...sample,
        cursor: sample.sampleId,
        sessionId: reportedAs(moved),
        projectKey: moved,
        workspaceId: null,
        agent: 'claude',
        model: null,
        revision: 1,
        currency: 'USD',
        quality: 'reported' as const
      }))
    )
    expect(history.getRunDetail(PROJECT, 'run_1')!.run.cost).toEqual({
      currency: 'USD',
      micros: '1500',
      quality: 'reported'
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
    history.usage.save(project, [lateSample])
    history.usage.save(project, [lateSample])

    const detail = history.getRunDetail(project, 'run_1')!
    expect(detail.run.cost).toEqual({ currency: 'USD', micros: '4500', quality: 'reported' })
    expect(detail.stages[0]!.checks[0]!.diagnostic).not.toContain('secretvalue999')
    expect(history.listRuns(project).runs).toHaveLength(1)
    expect(history.listRunChanges(project).events).toHaveLength(1)
    db.close()
  })
})
