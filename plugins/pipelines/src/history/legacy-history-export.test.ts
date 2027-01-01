import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildExportParts,
  main,
  parseExportArgs,
  rowsToLedgers,
  type ExportedLedger,
  type LegacyStreamRow
} from './legacy-history-export'

const AT = '2024-01-01T00:00:00.000Z'
let dir: string | null = null
afterEach(() => {
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
  }
  dir = null
})

function ledgerBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 1,
    ownerHostId: 'host-1',
    projectId: 'project:p1',
    workstreamId: 'ws-1',
    sequence: 3,
    runs: [
      {
        runId: 'r1',
        workstreamId: 'ws-1',
        revision: 1,
        status: 'completed',
        startedAt: AT,
        updatedAt: AT,
        finishedAt: AT,
        archivedAt: null,
        coverage: 'complete',
        definition: { kind: 'snapshot', id: 'a'.repeat(64) },
        stages: [
          {
            stageId: 'build',
            status: 'completed',
            attempts: 1,
            round: 0,
            openedAt: AT,
            finishedAt: AT,
            sessions: [],
            decisions: [],
            // Forged SQL is data to the exporter, never executed.
            checks: [
              {
                memberId: 'b'.repeat(64),
                outcome: 'fail',
                diagnostic: "'; DROP TABLE streams; --",
                attempt: 1,
                round: 0,
                at: AT
              }
            ]
          }
        ]
      }
    ],
    ...overrides
  })
}

function row(body: string, overrides: Partial<LegacyStreamRow> = {}): LegacyStreamRow {
  return { host: 'host-1', project: 'project:p1', id: 'ws-1', body, ...overrides }
}

describe('legacy-history-export (standalone, runs under plain node)', () => {
  it('converts only scope-matching rows and quarantines the rest by reason', () => {
    const { ledgers, skipped, reasons } = rowsToLedgers([
      row(ledgerBody()),
      row('not json'),
      row(ledgerBody(), { id: 'ws-other' })
    ])
    expect(ledgers).toHaveLength(1)
    expect(skipped).toBe(2)
    expect(reasons.invalid_json).toBe(1)
    expect(reasons.scope_mismatch).toBe(1)
    const runs = ledgers[0].runs as { stages: { checks: { diagnostic: string }[] }[] }[]
    expect(runs[0].stages[0].checks[0].diagnostic).toContain('DROP TABLE')
  })

  it('splits an oversized ledger across bound-sized, consistently numbered parts', () => {
    const manyRuns = Array.from({ length: 30 }, (_, i) => ({
      runId: `r${i}`,
      workstreamId: 'ws-1',
      revision: 1,
      status: 'completed',
      startedAt: AT,
      updatedAt: AT,
      finishedAt: AT,
      archivedAt: null,
      coverage: 'complete',
      definition: { kind: 'snapshot', id: 'a'.repeat(64) },
      stages: Array.from({ length: 4 }, (_, s) => ({
        stageId: `stage-${s}`,
        status: 'completed',
        attempts: 1,
        round: 0,
        openedAt: AT,
        finishedAt: AT,
        sessions: [],
        decisions: [],
        checks: [
          {
            memberId: 'b'.repeat(64),
            outcome: 'pass',
            diagnostic: 'x'.repeat(200),
            attempt: 1,
            round: 0,
            at: AT
          }
        ]
      }))
    }))
    const ledger: ExportedLedger = {
      version: 1,
      ownerHostId: 'host-1',
      projectId: 'project:p1',
      workstreamId: 'ws-1',
      sequence: 1,
      runs: manyRuns
    }
    const { files } = buildExportParts([ledger], {
      exportedAt: AT,
      fileName: 'pipelines.sqlite',
      maxBytes: 4096
    })
    expect(files.length).toBeGreaterThan(1)
    const encoder = new TextEncoder()
    let totalStages = 0
    let totalRuns = 0
    files.forEach((file, index) => {
      expect(encoder.encode(file.text).byteLength).toBeLessThanOrEqual(4096)
      expect(file.suffix).toBe(`.part-${String(index + 1).padStart(3, '0')}.json`)
      const parsed = JSON.parse(file.text) as {
        format: string
        part?: { index: number; total: number; id: string }
        ledgers: { runs: { stages: unknown[] }[] }[]
      }
      expect(parsed.format).toBe('quirky-pipelines-legacy-history')
      expect(parsed.part?.index).toBe(index + 1)
      expect(parsed.part?.total).toBe(files.length)
      expect(parsed.part?.id).toMatch(/^[a-f0-9]{64}$/)
      for (const part of parsed.ledgers) {
        totalRuns += part.runs.length
        for (const run of part.runs) {
          totalStages += run.stages.length
        }
      }
    })
    // Runs split by stages still reassemble to the original stage count.
    expect(totalStages).toBe(30 * 4)
    expect(totalRuns).toBeGreaterThanOrEqual(30)
  })

  it('never names a workstream twice in one part, which the importer would refuse', () => {
    const run = (runId: string, stageSizes: number[]) => ({
      runId,
      workstreamId: 'ws-1',
      stages: stageSizes.map((size, index) => ({
        stageId: `${runId}-${index}`,
        text: 'x'.repeat(size)
      }))
    })
    const ledger: ExportedLedger = {
      version: 1,
      ownerHostId: 'host-1',
      projectId: 'project:p1',
      workstreamId: 'ws-1',
      sequence: 1,
      runs: [run('before', [300]), run('large', [2000, 2000, 400]), run('after', [300])]
    }
    const { files } = buildExportParts([ledger], {
      exportedAt: AT,
      fileName: 'pipelines.sqlite',
      maxBytes: 4096
    })
    const parts: { ledgers: ExportedLedger[] }[] = files.map(({ text }) => JSON.parse(text))
    expect(parts.map(({ ledgers }) => ledgers.length)).toEqual(parts.map(() => 1))
    expect(
      parts.flatMap(({ ledgers }) => ledgers.flatMap(({ runs }) => runs.map(({ runId }) => runId)))
    ).toEqual(['before', 'large', 'large', 'after'])
  })

  it('main() reads a real legacy database read-only and refuses to overwrite without --force', () => {
    dir = mkdtempSync(join(tmpdir(), 'legacy-export-'))
    const dbPath = join(dir, 'pipelines.sqlite')
    const db = new DatabaseSync(dbPath)
    db.exec(
      'CREATE TABLE streams (host TEXT NOT NULL, project TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(host,project,id))'
    )
    db.prepare('INSERT INTO streams(host, project, id, body) VALUES(?,?,?,?)').run(
      'host-1',
      'project:p1',
      'ws-1',
      ledgerBody()
    )
    db.prepare('INSERT INTO streams(host, project, id, body) VALUES(?,?,?,?)').run(
      'host-1',
      'project:p1',
      'ws-broken',
      'not json'
    )
    db.close()

    const prefix = join(dir, 'legacy-history')
    expect(main([dbPath, prefix])).toBe(0)
    expect(existsSync(`${prefix}.json`)).toBe(true)
    const envelope = JSON.parse(readFileSync(`${prefix}.json`, 'utf8')) as {
      format: string
      ledgers: unknown[]
    }
    expect(envelope.format).toBe('quirky-pipelines-legacy-history')
    expect(envelope.ledgers).toHaveLength(1)

    // The legacy database is untouched and the table still exists.
    const reopened = new DatabaseSync(dbPath, { readOnly: true })
    const count = reopened.prepare('SELECT COUNT(*) AS n FROM streams').get()
    reopened.close()
    expect(count).toMatchObject({ n: 2 })

    expect(main([dbPath, prefix])).toBe(1)
    expect(main([dbPath, prefix, '--force'])).toBe(0)
    expect(main([join(dir, 'missing.sqlite'), prefix, '--force'])).toBe(1)
  })

  it('validates CLI arguments', () => {
    expect(parseExportArgs([])).toMatchObject({ error: expect.stringContaining('usage') })
    expect(parseExportArgs(['db.sqlite', 'out', '--max-bytes', '10'])).toMatchObject({
      error: expect.stringContaining('--max-bytes')
    })
    expect(parseExportArgs(['db.sqlite', 'out', '--max-bytes', '8192', '--force'])).toEqual({
      dbPath: 'db.sqlite',
      outPrefix: 'out',
      maxBytes: 8192,
      force: true
    })
  })
})
