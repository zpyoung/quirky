import { z } from 'zod'
import {
  evidenceRecordSchema,
  launchSnapshotSchema,
  type EvidenceRecord,
  type LaunchSnapshot
} from '../contracts/replay-records-v2'
import { sha256Hex, type PipelinesDb } from '../store/pipelines-db'

const ledgerRows = z.array(z.object({ key: z.string(), digest: z.string(), body_json: z.string() }))
const snapshotRow = z.object({ digest: z.string(), body_json: z.string() })

/** A page leaves room under the 64 KiB a plugin request may answer with. */
export const REPLAY_PAGE_BYTES = 48_000

export type WrittenRecord = Exclude<EvidenceRecord, { record: 'unreadable' }>

function readRecord(row: z.infer<typeof ledgerRows>[number]): EvidenceRecord {
  if (sha256Hex(row.body_json) !== row.digest) {
    return { record: 'unreadable', key: row.key, reason: 'altered' }
  }
  const parsed = evidenceRecordSchema.safeParse(JSON.parse(row.body_json))
  return parsed.success
    ? parsed.data
    : { record: 'unreadable', key: row.key, reason: 'unsupported' }
}

/** Append-only records of a run. Writing a key again changes nothing, so a replay is counted once. */
export class EvidenceLedger {
  constructor(private readonly store: PipelinesDb) {}

  saveSnapshot(projectKey: string, runId: string, snapshot: LaunchSnapshot): void {
    const body = JSON.stringify(launchSnapshotSchema.parse(snapshot))
    this.store.db
      .prepare(
        `INSERT OR IGNORE INTO run_snapshots(project_key, run_id, digest, body_json)
         VALUES (?, ?, ?, ?)`
      )
      .run(projectKey, runId, sha256Hex(body), body)
  }

  snapshot(projectKey: string, runId: string): LaunchSnapshot | { unknown: string } {
    const found = this.store.db
      .prepare('SELECT digest, body_json FROM run_snapshots WHERE project_key = ? AND run_id = ?')
      .get(projectKey, runId)
    if (!found) {
      return { unknown: 'recorded_before_snapshots' }
    }
    const row = snapshotRow.parse(found)
    if (sha256Hex(row.body_json) !== row.digest) {
      return { unknown: 'altered' }
    }
    // A newer Pipelines may have written it before a rollback.
    const parsed = launchSnapshotSchema.safeParse(JSON.parse(row.body_json))
    return parsed.success ? parsed.data : { unknown: 'unsupported' }
  }

  keys(projectKey: string, runId: string): Set<string> {
    const rows = this.store.db
      .prepare('SELECT key FROM run_evidence WHERE project_key = ? AND run_id = ?')
      .all(projectKey, runId)
    return new Set(rows.flatMap(({ key }) => (typeof key === 'string' ? [key] : [])))
  }

  append(projectKey: string, runId: string, record: WrittenRecord): void {
    const body = JSON.stringify(evidenceRecordSchema.parse(record))
    this.store.db
      .prepare(
        `INSERT OR IGNORE INTO run_evidence(
           project_key, run_id, key, stage_id, record, digest, body_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(projectKey, runId, record.key, record.stageId, record.record, sha256Hex(body), body)
  }

  records(projectKey: string, runId: string): EvidenceRecord[] {
    return this.page(projectKey, { runId, limit: -1 }, Number.POSITIVE_INFINITY).records
  }

  page(
    projectKey: string,
    query: { runId: string; stageId?: string; record?: string; cursor?: string; limit: number },
    maxBytes = REPLAY_PAGE_BYTES
  ): { records: EvidenceRecord[]; cursor: string | null } {
    let after = 0
    if (query.cursor !== undefined) {
      const position = z
        .object({ seq: z.number() })
        .safeParse(
          this.store.db
            .prepare(
              'SELECT seq FROM run_evidence WHERE project_key = ? AND run_id = ? AND key = ?'
            )
            .get(projectKey, query.runId, query.cursor)
        )
      if (!position.success) {
        throw new Error('cursor_expired')
      }
      after = position.data.seq
    }
    const filters = [
      ...(query.stageId ? [{ sql: ' AND stage_id = ?', value: query.stageId }] : []),
      ...(query.record ? [{ sql: ' AND record = ?', value: query.record }] : [])
    ]
    const rows = ledgerRows.parse(
      this.store.db
        .prepare(
          `SELECT key, digest, body_json FROM run_evidence
           WHERE project_key = ? AND run_id = ? AND seq > ?${filters.map(({ sql }) => sql).join('')}
           ORDER BY seq LIMIT ?`
        )
        .all(
          projectKey,
          query.runId,
          after,
          ...filters.map(({ value }) => value),
          query.limit < 0 ? -1 : query.limit + 1
        )
    )
    const records: EvidenceRecord[] = []
    let bytes = 0
    for (const row of rows) {
      bytes += Buffer.byteLength(row.body_json, 'utf8')
      if (records.length === query.limit || (records.length > 0 && bytes > maxBytes)) {
        break
      }
      records.push(readRecord(row))
    }
    return {
      records,
      cursor: records.length < rows.length ? (records.at(-1)?.key ?? null) : null
    }
  }
}
