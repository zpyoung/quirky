import type { WorkAttempt, WorkEvidenceRecord, WorkTrace } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import type { EvaluationsDb } from '../store/evaluations-db'
import { isKnown, workPullRequests, workRecord, workRun, workTrace } from './work-record'

export type ImportState = 'never' | 'unchecked' | 'ok' | 'unavailable' | 'failed'

/** `erased` and `expired` were here once. Neither says anything about what they cost. */
export type HeldTrace = WorkTrace | { state: 'erased' | 'expired' }
export type HeldAttempt = Omit<WorkAttempt, 'trace'> & { trace: HeldTrace }
export type HeldRecord = Omit<WorkEvidenceRecord, 'attempts'> & {
  attempts: HeldAttempt[]
  /** Records that came under this ID and said it was other work. The first one was kept. */
  conflicts: number
}

const importRow = z
  .object({
    following: z.number(),
    state: z.enum(['never', 'unchecked', 'ok', 'unavailable', 'failed']),
    checked_at: z.number().nullable(),
    completed_at: z.number().nullable(),
    withheld: z.number(),
    removed: z.number(),
    unreadable: z.number()
  })
  .transform((row) => ({
    following: row.following === 1,
    state: row.state,
    checkedAt: row.checked_at,
    completedAt: row.completed_at,
    withheld: row.withheld,
    removed: row.removed,
    unreadable: row.unreadable
  }))
const recordRow = z.object({ record_json: z.string(), conflicts: z.number() })
const traceRow = z.object({
  record_id: z.string(),
  attempt_id: z.string(),
  trace_json: z.string().nullable(),
  gone: z.enum(['erased', 'expired']).nullable()
})
const revisionRow = z.object({ record_id: z.string(), revision: z.string() })
const pullRequestRow = z.object({ run: z.string(), pull_requests: z.string() })
const collectionRow = z.object({ collection: z.string() })

const isHeld = (trace: WorkTrace): trace is Extract<WorkTrace, { collection: string }> =>
  trace.state === 'recorded' || trace.state === 'partial'

/** What may never differ between two deliveries of one ID. The agent isn't in it: a chat can change it. */
const identity = ({ source, run, task }: WorkEvidenceRecord): string =>
  canonicalDigest('work-identity', {
    source,
    task,
    run: { ...run, continues: null, startedFreshFrom: null }
  })

/** One project's copy of what its host exported. A record is replaced as a whole, but an attempt that
 *  its host no longer names was still made and still cost something, so it stays. */
export class WorkEvidenceStore {
  constructor(
    private readonly store: EvaluationsDb,
    private readonly project: string
  ) {}

  transaction<T>(work: () => T): T {
    return this.store.transaction(work)
  }

  importState() {
    const row = this.store.db
      .prepare('SELECT * FROM work_imports WHERE project_key = ?')
      .get(this.project)
    return importRow.parse(
      row ?? {
        following: 0,
        state: 'never',
        checked_at: null,
        completed_at: null,
        withheld: 0,
        removed: 0,
        unreadable: 0
      }
    )
  }

  follow(following: boolean): void {
    this.store.db
      .prepare(
        `INSERT INTO work_imports(project_key, following) VALUES (?1, ?2)
         ON CONFLICT(project_key) DO UPDATE SET following = ?2`
      )
      .run(this.project, following ? 1 : 0)
  }

  noteCheck(state: ImportState, at: number): void {
    this.store.db
      .prepare('UPDATE work_imports SET state = ?, checked_at = ? WHERE project_key = ?')
      .run(state, at, this.project)
  }

  /** `told` is what the host heard is held here. It hears again once some of that is gone. */
  noteHeard(told: readonly string[], at: number): void {
    const held = new Set(this.collections())
    this.noteCheck(told.every((collection) => held.has(collection)) ? 'ok' : 'unchecked', at)
  }

  /** What a person imported from a file, or everything. */
  forget(source: 'benchmark' | 'all'): void {
    this.store.erase(() => {
      if (source === 'all') {
        deleteWorkEvidence(this.store, this.project)
      } else {
        ;[...this.revisions(source).keys()].forEach((id) => this.remove(id))
      }
    })
  }

  /**
   * A chat that a whole pass didn't name was deleted on its host. `unreadable` is null for a pass that
   * only asked what was deleted, which says nothing about how complete the reading is.
   */
  completePass(
    named: ReadonlySet<string>,
    {
      told,
      withheld,
      unreadable,
      at
    }: { told: readonly string[]; withheld: number; unreadable: number | null; at: number }
  ): void {
    const gone = [...this.revisions('chat').keys()].filter((id) => !named.has(id))
    const complete = () => {
      gone.forEach((id) => this.remove(id))
      this.store.db
        .prepare(
          `UPDATE work_imports SET withheld = ?2,
             completed_at = CASE WHEN ?3 IS NULL THEN completed_at ELSE ?1 END,
             unreadable = COALESCE(?3, unreadable), removed = removed + ?4 WHERE project_key = ?5`
        )
        .run(at, withheld, unreadable, gone.length, this.project)
      this.noteHeard(told, at)
    }
    if (gone.length > 0) {
      this.store.erase(complete)
    } else {
      this.store.transaction(complete)
    }
  }

  revisions(source: WorkEvidenceRecord['source']): Map<string, string> {
    const rows = this.store.db
      .prepare('SELECT record_id, revision FROM work_records WHERE project_key = ? AND source = ?')
      .all(this.project, source)
      .map((row) => revisionRow.parse(row))
    return new Map(rows.map((row) => [row.record_id, row.revision]))
  }

  collections(): string[] {
    return this.store.db
      .prepare(
        `SELECT DISTINCT collection FROM work_traces
         WHERE project_key = ? AND collection IS NOT NULL ORDER BY collection`
      )
      .all(this.project)
      .map((row) => collectionRow.parse(row).collection)
  }

  dropCollections(collections: readonly string[]): void {
    if (collections.length === 0) {
      return
    }
    this.store.erase(() => {
      const drop = this.store.db.prepare(
        `UPDATE work_traces SET collection = NULL, retain_until = NULL, trace_json = NULL,
           gone = 'erased' WHERE project_key = ? AND collection = ?`
      )
      collections.forEach((collection) => drop.run(this.project, collection))
    })
  }

  /** `duplicate` changed nothing. `conflict` names other work, so what was here first stays. */
  save(
    record: WorkEvidenceRecord,
    revision: string,
    at: number
  ): 'saved' | 'duplicate' | 'conflict' {
    const row = this.store.db
      .prepare(
        'SELECT record_json, conflicts FROM work_records WHERE project_key = ? AND record_id = ?'
      )
      .get(this.project, record.id)
    const held = row && workRecord.parse(JSON.parse(recordRow.parse(row).record_json))
    if (held && this.revisions(held.source).get(record.id) === revision) {
      return 'duplicate'
    }
    // A benchmark's try is over when it is written, so another version of it is not news.
    if (held && (identity(held) !== identity(record) || held.source === 'benchmark')) {
      this.store.db
        .prepare(
          `UPDATE work_records SET conflicts = conflicts + 1 WHERE project_key = ? AND record_id = ?`
        )
        .run(this.project, record.id)
      return 'conflict'
    }
    const first = held && !isKnown(record.claims.first) ? held.claims.first : record.claims.first
    const named = new Set(record.attempts.map(({ id }) => id))
    const dropped = (held?.attempts ?? []).filter(({ id }) => !named.has(id))
    const kept: WorkEvidenceRecord = {
      ...record,
      claims: { ...record.claims, first },
      attempts: [
        ...dropped.map((attempt) => ({ ...attempt, end: 'replaced' as const })),
        ...record.attempts.map((attempt) =>
          isHeld(attempt.trace) ? { ...attempt, trace: { state: 'missing' as const } } : attempt
        )
      ]
    }
    this.store.transaction(() => {
      this.store.db
        .prepare(
          `INSERT INTO work_records(project_key, record_id, source, revision, record_json, imported_at)
           VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project_key, record_id) DO UPDATE SET
             revision = excluded.revision, record_json = excluded.record_json,
             imported_at = excluded.imported_at`
        )
        .run(this.project, record.id, record.source, revision, JSON.stringify(kept), at)
      record.attempts.forEach(({ id, trace }) => this.saveTrace(record.id, id, trace))
    })
    return 'saved'
  }

  /** While Observe is off or can't answer it deleted nothing, so what came before still holds. */
  private saveTrace(recordId: string, attemptId: string, trace: WorkTrace): void {
    if (isHeld(trace)) {
      this.store.db
        .prepare(
          `INSERT OR REPLACE INTO work_traces(project_key, record_id, attempt_id, collection,
             retain_until, trace_json, gone) VALUES (?, ?, ?, ?, ?, ?, NULL)`
        )
        .run(
          this.project,
          recordId,
          attemptId,
          trace.collection,
          trace.retainUntil,
          JSON.stringify(trace)
        )
    } else if (trace.state !== 'off' && trace.state !== 'unavailable') {
      this.store.db
        .prepare(
          `DELETE FROM work_traces
           WHERE project_key = ? AND record_id = ? AND attempt_id = ? AND gone IS NULL`
        )
        .run(this.project, recordId, attemptId)
    }
  }

  records(): HeldRecord[] {
    const traces = new Map(
      this.store.db
        .prepare(
          `SELECT record_id, attempt_id, trace_json, gone FROM work_traces WHERE project_key = ?`
        )
        .all(this.project)
        .map((row) => traceRow.parse(row))
        .map((row): [string, HeldTrace] => [
          `${row.record_id}\0${row.attempt_id}`,
          row.trace_json === null
            ? { state: row.gone ?? 'expired' }
            : workTrace.parse(JSON.parse(row.trace_json))
        ])
    )
    return this.store.db
      .prepare(
        'SELECT record_json, conflicts FROM work_records WHERE project_key = ? ORDER BY record_id'
      )
      .all(this.project)
      .map((row) => {
        const { record_json: json, conflicts } = recordRow.parse(row)
        const record = workRecord.parse(JSON.parse(json))
        return {
          ...record,
          conflicts,
          attempts: record.attempts.map((attempt) => ({
            ...attempt,
            trace: traces.get(`${record.id}\0${attempt.id}`) ?? attempt.trace
          }))
        }
      })
  }

  /** What says which pull requests a chat opened. Reading its whole record costs far more. */
  chatsWithPullRequests(): Pick<WorkEvidenceRecord, 'run' | 'pullRequests'>[] {
    return this.store.db
      .prepare(
        `SELECT json_extract(record_json, '$.run') AS run,
           json_extract(record_json, '$.pullRequests') AS pull_requests
         FROM work_records WHERE project_key = ? AND source = 'chat'
           AND json_array_length(record_json, '$.pullRequests') > 0`
      )
      .all(this.project)
      .map((row) => {
        const { run, pull_requests: pullRequests } = pullRequestRow.parse(row)
        return {
          run: workRun.parse(JSON.parse(run)),
          pullRequests: workPullRequests.parse(JSON.parse(pullRequests))
        }
      })
  }

  private remove(recordId: string): void {
    for (const table of ['work_records', 'work_traces']) {
      this.store.db
        .prepare(`DELETE FROM ${table} WHERE project_key = ? AND record_id = ?`)
        .run(this.project, recordId)
    }
  }
}

/** Following stops too. The host hears at the next pass that nothing is held any more. */
export function deleteWorkEvidence(store: EvaluationsDb, project: string): void {
  for (const table of ['work_records', 'work_traces']) {
    store.db.prepare(`DELETE FROM ${table} WHERE project_key = ?`).run(project)
  }
  store.db
    .prepare(
      `INSERT OR REPLACE INTO work_imports(project_key)
       SELECT project_key FROM work_imports WHERE project_key = ?`
    )
    .run(project)
}

/** Of every project, also one whose grant ended, because its host can no longer ask for it. */
export function expireTraces(store: EvaluationsDb, now: number): void {
  const due = store.db
    .prepare('SELECT 1 AS found FROM work_traces WHERE retain_until <= ? LIMIT 1')
    .get(now)
  if (due) {
    store.erase(() =>
      store.db
        .prepare(
          `UPDATE work_traces SET collection = NULL, retain_until = NULL, trace_json = NULL,
             gone = 'expired' WHERE retain_until <= ?`
        )
        .run(now)
    )
  }
}
