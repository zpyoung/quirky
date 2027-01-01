import { describe, expect, it } from 'vitest'
import {
  LEGACY_EXPORT_FORMAT,
  MAX_LEGACY_EXPORT_BYTES,
  type LegacyLedger,
  type LegacyRun
} from './legacy-history-schema'
import {
  legacyExportByteLength,
  legacyStreamKey,
  mergeLegacyRuns,
  planLegacyImport,
  type LegacyExistingStream
} from './legacy-history-import'
import { legacyDigest, sanitizeLegacyRun } from './legacy-history-redact'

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
            usage: []
          }
        ],
        decisions: [],
        checks: [
          {
            memberId: 'b'.repeat(64),
            outcome: 'pass',
            diagnostic: 'ok',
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

function makeLedger(runs: LegacyRun[], sequence = 1, projectId = PROJECT): LegacyLedger {
  return {
    version: 1,
    ownerHostId: 'host-1',
    projectId,
    workstreamId: 'ws-1',
    sequence,
    runs
  }
}

function partText(ledgers: unknown[]): string {
  return JSON.stringify({
    format: LEGACY_EXPORT_FORMAT,
    version: 1,
    exportedAt: AT,
    source: { kind: 'legacy-sqlite', fileName: 'pipelines.sqlite' },
    ledgers
  })
}

function existingFrom(ledger: LegacyLedger): Map<string, LegacyExistingStream> {
  const runs = ledger.runs.map(sanitizeLegacyRun)
  return new Map([
    [
      legacyStreamKey(ledger.ownerHostId, ledger.workstreamId),
      { sequence: ledger.sequence, digest: legacyDigest(runs), runs }
    ]
  ])
}

describe('legacy export planning', () => {
  it('accepts a native anchor repository only when it belongs to the selected project', () => {
    const input = {
      projectKey: PROJECT,
      exportText: partText([makeLedger([makeRun('from-repo')], 1, 'repo-1')]),
      optIn: true,
      existing: new Map()
    }
    expect(planLegacyImport({ ...input, sourceRepoIds: ['other'] }).writes).toEqual([])
    expect(
      planLegacyImport({ ...input, sourceRepoIds: ['repo-1'] }).writes[0]?.runs[0]?.runId
    ).toBe('from-repo')
  })

  it('refuses to plan without explicit opt-in, and refuses oversized or malformed parts', () => {
    const text = partText([makeLedger([makeRun('r1')])])
    expect(() =>
      planLegacyImport({ projectKey: PROJECT, exportText: text, optIn: false, existing: new Map() })
    ).toThrow('legacy_import_not_confirmed')
    expect(() =>
      planLegacyImport({
        projectKey: PROJECT,
        exportText: 'x'.repeat(MAX_LEGACY_EXPORT_BYTES + 1),
        optIn: true,
        existing: new Map()
      })
    ).toThrow('legacy_export_too_large')
    expect(() =>
      planLegacyImport({
        projectKey: PROJECT,
        exportText: '{nope',
        optIn: true,
        existing: new Map()
      })
    ).toThrow('legacy_export_invalid')
    expect(() =>
      planLegacyImport({
        projectKey: PROJECT,
        exportText: JSON.stringify({ format: 'something-else', ledgers: [] }),
        optIn: true,
        existing: new Map()
      })
    ).toThrow('legacy_export_invalid')
    expect(legacyExportByteLength('éé')).toBe(4)
  })

  it('quarantines bad ledgers without rejecting good ones in the same part', () => {
    const badTime = makeLedger([makeRun('bad')])
    badTime.runs[0].startedAt = 'not-a-date'
    const wrongScope = makeLedger([makeRun('r2', { workstreamId: 'ws-other' })])
    const good = makeLedger([makeRun('r1')])
    const duplicate = makeLedger([makeRun('r3')])
    const otherProject = makeLedger([makeRun('r4', { workstreamId: 'ws-9' })], 1, 'project:other')
    otherProject.workstreamId = 'ws-9'
    const plan = planLegacyImport({
      projectKey: PROJECT,
      exportText: partText([badTime, wrongScope, good, duplicate, otherProject]),
      optIn: true,
      existing: new Map()
    })
    expect(plan.summary.ledgersAccepted).toBe(1)
    expect(plan.writes).toHaveLength(1)
    expect(plan.writes[0].runs.map((r) => r.runId)).toEqual(['r1'])
    const reasons = plan.summary.quarantined.map((q) => q.reason)
    expect(reasons).toContain('invalid_ledger')
    expect(reasons).toContain('scope_mismatch')
    expect(reasons).toContain('duplicate_ledger')
    expect(reasons).toContain('project_mismatch')
  })

  it('redacts secrets and absolute paths, and hashes non-token identifiers', () => {
    const run = makeRun('r1')
    run.stages[0].checks[0].diagnostic =
      'token=hunter2secretvalue failed at /Users/alice/project/src/file.ts'
    run.stages[0].sessions[0].agent = '/opt/private-agent/bin/run'
    run.stages[0].sessions[0].sessionId = 'session with spaces'
    const plan = planLegacyImport({
      projectKey: PROJECT,
      exportText: partText([makeLedger([run])]),
      optIn: true,
      existing: new Map()
    })
    const stored = plan.writes[0].runs[0]
    const diagnostic = stored.stages[0].checks[0].diagnostic
    expect(diagnostic).not.toContain('hunter2secretvalue')
    expect(diagnostic).not.toContain('/Users/alice')
    expect(diagnostic).toContain('[REDACTED]')
    expect(stored.stages[0].sessions[0].agent).toMatch(/^redacted-[a-f0-9]{12}$/)
    expect(stored.stages[0].sessions[0].sessionId).toMatch(/^redacted-[a-f0-9]{12}$/)
    // A well-formed 64-hex member digest is attribution, not a secret: it survives.
    expect(stored.stages[0].sessions[0].memberId).toBe('b'.repeat(64))
    // Sanitization is stable: the same source value maps to the same placeholder.
    const again = sanitizeLegacyRun(run)
    expect(again.stages[0].sessions[0].agent).toBe(stored.stages[0].sessions[0].agent)
  })

  it('treats a lower sequence as stale and a same-sequence rewrite as a conflict', () => {
    const existing = existingFrom(makeLedger([makeRun('r1')], 5))
    const stale = planLegacyImport({
      projectKey: PROJECT,
      exportText: partText([makeLedger([makeRun('r9')], 3)]),
      optIn: true,
      existing
    })
    expect(stale.summary.staleLedgers).toBe(1)
    expect(stale.writes).toEqual([])

    const tampered = makeRun('r1')
    tampered.stages[0].checks[0].diagnostic = 'rewritten outcome'
    const conflict = planLegacyImport({
      projectKey: PROJECT,
      exportText: partText([makeLedger([tampered], 5)]),
      optIn: true,
      existing
    })
    expect(conflict.summary.conflicts).toBe(1)
    expect(conflict.writes).toEqual([])
  })

  it('accepts the next slice of a split export at the same sequence when nothing overlaps', () => {
    const existing = existingFrom(makeLedger([makeRun('r1')], 2))
    const plan = planLegacyImport({
      projectKey: PROJECT,
      exportText: partText([makeLedger([makeRun('r2')], 2)]),
      optIn: true,
      existing
    })
    expect(plan.summary.conflicts).toBe(0)
    expect(plan.summary.ledgersAccepted).toBe(1)
    expect(plan.writes[0].runs.map((r) => r.runId).sort()).toEqual(['r1', 'r2'])
  })

  it('takes newer runs and stages from the later parts of a newer export', () => {
    // an earlier part of the newer export already raised the stored sequence to its own.
    const importPart = (stored: LegacyRun, run: LegacyRun) =>
      planLegacyImport({
        projectKey: PROJECT,
        exportText: partText([makeLedger([run, makeRun('r2')], 7)]),
        optIn: true,
        existing: existingFrom(makeLedger([stored], 7))
      })
    const unfinished = makeRun('r1', { status: 'running', finishedAt: null })
    const finished = importPart(unfinished, makeRun('r1', { revision: 2 }))
    expect(finished.summary.conflicts).toBe(0)
    expect(finished.writes[0].runs).toMatchObject([
      { runId: 'r1', status: 'completed', revision: 2 },
      { runId: 'r2' }
    ])

    // a run too large for one part brings its stages in several, all at the same revision.
    const grown = makeRun('r1')
    grown.stages[0].checks.push({ ...grown.stages[0].checks[0], attempt: 2 })
    const sliced = importPart(makeRun('r1'), grown)
    expect(sliced.summary.conflicts).toBe(0)
    expect(sliced.writes[0].runs[0].stages[0].checks).toHaveLength(2)

    const [failed, other] = [makeRun('r1'), makeRun('r1')]
    failed.stages[0].status = 'failed'
    other.stages[0].sessions[0].outcome = 'fail'
    for (const contradiction of [failed, other]) {
      const plan = importPart(makeRun('r1'), contradiction)
      expect(plan.summary.conflicts).toBe(1)
      expect(plan.writes).toEqual([])
    }
  })

  it('merge is idempotent: re-merging identical runs changes nothing', () => {
    const runs = [makeRun('r1'), makeRun('r2')]
    const merged = mergeLegacyRuns(runs, structuredClone(runs))
    expect(merged.imported).toBe(0)
    expect(merged.unchanged).toBe(2)
    expect(legacyDigest(merged.runs)).toBe(legacyDigest(runs))
  })
})
