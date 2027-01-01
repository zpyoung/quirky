import { describe, expect, it } from 'vitest'
import { PipelinesDb } from '../store/pipelines-db'
import { LEGACY_EXPORT_FORMAT, type LegacyLedger, type LegacyRun } from './legacy-history-schema'
import { LegacyHistoryStore } from './legacy-history-store'

const PROJECT = 'project:p1'
const AT = '2024-01-01T00:00:00.000Z'

function makeRun(runId: string, overrides: Partial<LegacyRun> = {}): LegacyRun {
  return {
    definition: { kind: 'snapshot', id: 'a'.repeat(64) },
    revision: 1,
    finishedAt: AT,
    archivedAt: null,
    coverage: 'complete',
    runId,
    workstreamId: 'ws-1',
    status: 'completed',
    startedAt: AT,
    updatedAt: AT,
    stages: [
      {
        stageId: 'build',
        status: 'completed',
        attempts: 1,
        round: 0,
        openedAt: AT,
        finishedAt: AT,
        sessions: [
          {
            attempt: 1,
            sessionId: 'session-1',
            memberId: 'b'.repeat(64),
            role: 'work',
            round: 0,
            agent: 'codex',
            model: 'gpt-test',
            startedAt: AT,
            endedAt: AT,
            outcome: 'pass',
            usage: [
              {
                sampleId: 'u1',
                revision: 1,
                capturedAt: 100,
                micros: 100,
                currency: 'USD',
                quality: 'reported'
              },
              {
                sampleId: 'u2',
                revision: 2,
                capturedAt: 200,
                micros: 250,
                currency: 'USD',
                quality: 'reported'
              }
            ]
          }
        ],
        decisions: [],
        checks: [
          {
            memberId: 'b'.repeat(64),
            outcome: 'pass',
            diagnostic: 'diagnostic-secret-text',
            attempt: 1,
            round: 0,
            at: AT
          }
        ]
      }
    ],
    ...overrides
  }
}

function partText(runs: LegacyRun[], sequence = 1): string {
  const ledger: LegacyLedger = {
    version: 1,
    ownerHostId: 'host-1',
    projectId: PROJECT,
    workstreamId: 'ws-1',
    sequence,
    runs
  }
  return JSON.stringify({
    format: LEGACY_EXPORT_FORMAT,
    version: 1,
    exportedAt: AT,
    source: { kind: 'legacy-sqlite', fileName: 'pipelines.sqlite' },
    ledgers: [ledger]
  })
}

function withStore<T>(work: (store: LegacyHistoryStore, db: PipelinesDb) => T): T {
  const db = new PipelinesDb(':memory:', { inMemory: true })
  try {
    return work(new LegacyHistoryStore(db.db), db)
  } finally {
    db.close()
  }
}

describe('LegacyHistoryStore', () => {
  it('imports under explicit opt-in only, idempotently, without touching native runs', () => {
    withStore((store, db) => {
      const text = partText([makeRun('r1')])
      expect(() => store.importLegacyExport(PROJECT, text, { optIn: false })).toThrow(
        'legacy_import_not_confirmed'
      )
      const first = store.importLegacyExport(PROJECT, text, { optIn: true, importedBy: 'user-1' })
      expect(first.ledgersAccepted).toBe(1)
      expect(first.runsImported).toBe(1)
      const second = store.importLegacyExport(PROJECT, text, { optIn: true, importedBy: 'user-1' })
      expect(second.ledgersAccepted).toBe(0)
      expect(second.ledgersUnchanged).toBe(1)
      expect(store.listLegacyRuns(PROJECT).runs).toHaveLength(1)
      const native = db.db.prepare('SELECT COUNT(*) AS n FROM runs').get() as { n: number }
      expect(Number(native.n)).toBe(0)
    })
  })

  it('pages bounded summaries, invalidates cursors after a newer import, and filters by status', () => {
    withStore((store) => {
      store.importLegacyExport(
        PROJECT,
        partText([
          makeRun('r1'),
          makeRun('r2', { status: 'stopped', startedAt: '2024-01-02T00:00:00.000Z' }),
          makeRun('r3', { startedAt: '2024-01-03T00:00:00.000Z' })
        ]),
        { optIn: true }
      )
      const page1 = store.listLegacyRuns(PROJECT, { limit: 2 })
      expect(page1.runs.map((r) => r.runId)).toEqual(['r3', 'r2'])
      expect(page1.nextCursor).not.toBeNull()
      // Bounded transfer: summaries carry no stages, diagnostics, or session ids.
      const serialized = JSON.stringify(page1.runs)
      expect(serialized).not.toContain('diagnostic-secret-text')
      expect(serialized).not.toContain('session-1')
      expect(serialized).not.toContain('"stages"')
      const page2 = store.listLegacyRuns(PROJECT, {
        cursor: page1.nextCursor ?? undefined,
        limit: 2
      })
      expect(page2.runs.map((r) => r.runId)).toEqual(['r1'])
      expect(page2.nextCursor).toBeNull()

      store.importLegacyExport(PROJECT, partText([makeRun('r4')], 2), { optIn: true })
      expect(() =>
        store.listLegacyRuns(PROJECT, { cursor: page1.nextCursor ?? undefined, limit: 2 })
      ).toThrow('stale_legacy_cursor')
      expect(store.listLegacyRuns(PROJECT, { status: 'stopped' }).runs.map((r) => r.runId)).toEqual(
        ['r2']
      )
    })
  })

  it('serves a read-only detail with cumulative-delta costs and digest stale checks', () => {
    withStore((store) => {
      store.importLegacyExport(PROJECT, partText([makeRun('r1')]), {
        optIn: true,
        importedBy: 'user-1'
      })
      const listed = store.listLegacyRuns(PROJECT).runs[0]
      expect(listed.cost).toEqual({ currency: 'USD', micros: '250', quality: 'reported' })
      const detail = store.getLegacyRunDetail(PROJECT, {
        ownerHostId: 'host-1',
        workstreamId: 'ws-1',
        runId: 'r1'
      })
      expect(detail.readOnly).toBe(true)
      expect(detail.canResume).toBe(false)
      expect(detail.sourceDigest).toBe(listed.sourceDigest)
      expect(detail.stages[0].cost.micros).toBe('250')
      expect(detail.stages[0].sessions[0].cost.micros).toBe('250')
      // Session/member ids are truncated in transfer; the diagnostic is present here.
      expect(detail.stages[0].sessions[0].memberId).not.toBe('b'.repeat(64))
      expect(detail.stages[0].checks[0].diagnostic).toBe('diagnostic-secret-text')
      expect(() =>
        store.getLegacyRunDetail(
          PROJECT,
          { ownerHostId: 'host-1', workstreamId: 'ws-1', runId: 'r1' },
          { expectedDigest: 'f'.repeat(64) }
        )
      ).toThrow('stale_legacy_history')
      expect(() =>
        store.getLegacyRunDetail(PROJECT, {
          ownerHostId: 'host-1',
          workstreamId: 'ws-1',
          runId: 'missing'
        })
      ).toThrow('legacy_run_not_found')
    })
  })

  it('keeps every run of a workstream whose export took several parts', () => {
    withStore((store) => {
      const runs = Array.from({ length: 70 }, (_, index) => makeRun(`r${index}`))
      for (let start = 0; start < runs.length; start += 20) {
        store.importLegacyExport(PROJECT, partText(runs.slice(start, start + 20)), { optIn: true })
      }
      const found: string[] = []
      let cursor: string | null = null
      do {
        const page = store.listLegacyRuns(PROJECT, { limit: 25, cursor: cursor ?? undefined })
        expect(page.degraded).toBe(false)
        found.push(...page.runs.map(({ runId }) => runId))
        cursor = page.nextCursor
      } while (cursor)
      expect(found.toSorted()).toEqual(runs.map(({ runId }) => runId).toSorted())
    })
  })

  it('accepts a stage with more checks than one page would show', () => {
    withStore((store) => {
      const run = makeRun('r1')
      const check = run.stages[0].checks[0]
      run.stages[0].checks = Array.from({ length: 60 }, (_, round) => ({ ...check, round }))
      const summary = store.importLegacyExport(PROJECT, partText([run]), { optIn: true })
      expect(summary).toMatchObject({ ledgersAccepted: 1, quarantined: [] })
    })
  })

  it('counts a session that went on into the next stage once', () => {
    withStore((store) => {
      const run = makeRun('r1')
      const [build] = run.stages
      const [session] = build.sessions
      const later = { ...session.usage[1], sampleId: 'u3', capturedAt: 300, micros: 400 }
      run.stages.push({
        ...build,
        stageId: 'review',
        sessions: [{ ...session, startedAt: '2024-01-01T01:00:00.000Z', usage: [later] }]
      })
      store.importLegacyExport(PROJECT, partText([run]), { optIn: true })
      expect(store.listLegacyRuns(PROJECT).runs[0].cost.micros).toBe('400')
      const detail = store.getLegacyRunDetail(PROJECT, {
        ownerHostId: 'host-1',
        workstreamId: 'ws-1',
        runId: 'r1'
      })
      expect(detail.run.cost.micros).toBe('400')
      expect(detail.stages.map(({ cost }) => cost.micros)).toEqual(['250', '150'])
      expect(detail.stages[1].sessions[0].cost.micros).toBe('150')
    })
  })

  it('pages detail stages so a reply stays within the bridge cap', () => {
    withStore((store) => {
      const run = makeRun('r1')
      run.stages = Array.from({ length: 5 }, (_, i) => ({
        ...run.stages[0],
        stageId: `stage-${i}`
      }))
      store.importLegacyExport(PROJECT, partText([run]), { optIn: true })
      const first = store.getLegacyRunDetail(PROJECT, {
        ownerHostId: 'host-1',
        workstreamId: 'ws-1',
        runId: 'r1'
      })
      expect(first.stages.map((s) => s.stageId)).toEqual(['stage-0', 'stage-1', 'stage-2'])
      expect(first.totalStages).toBe(5)
      const second = store.getLegacyRunDetail(
        PROJECT,
        { ownerHostId: 'host-1', workstreamId: 'ws-1', runId: 'r1' },
        { stageCursor: first.nextStageCursor ?? undefined, expectedDigest: first.sourceDigest }
      )
      expect(second.stages.map((s) => s.stageId)).toEqual(['stage-3', 'stage-4'])
      expect(second.nextStageCursor).toBeNull()
    })
  })

  it('skips a corrupt stored row as degraded instead of failing the whole list', () => {
    withStore((store, db) => {
      store.importLegacyExport(PROJECT, partText([makeRun('r1')]), { optIn: true })
      db.db.prepare('UPDATE legacy_history_streams SET body_json = ?').run('{"broken":true}')
      const page = store.listLegacyRuns(PROJECT)
      expect(page.degraded).toBe(true)
      expect(page.runs).toEqual([])
      expect(store.hasLegacyHistory(PROJECT)).toBe(false)
    })
  })
})
