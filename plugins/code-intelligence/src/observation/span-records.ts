import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import {
  importReceipt,
  observedSpan,
  type ImportReceipt,
  type ObservationLimits,
  type ObservationSummary,
  type ObservedSpan,
  type ReadSpan,
  type RefusedReason,
  type StreamSummary
} from './observation-contract'
import type { ReadExport } from './span-export'

/** With 64 receipts, a summary of this many also fits into one scoped request. */
const STREAMS_SHOWN = 50
const HOLES_SHOWN = 10
/** With the text around it, this stays below the 64 KiB a scoped request may return. */
const PAGE_BYTES = 40 * 1024

const count = z.object({ total: z.number() })
const bodyRow = z.object({ body: z.string() })
const spanRow = z.object({ id: z.string(), body: z.string() })
const reasonRow = z.object({
  reason: z.enum(['unsupported_version', 'malformed_event', 'revision_conflict']),
  total: z.number()
})
const streamRow = z.object({
  id: z.string(),
  expected: z.number().nullable(),
  sampling: z.number().nullable(),
  conflicting: z.number(),
  held: z.number()
})
const holeRow = z.object({ gap_from: z.number(), gap_to: z.number(), total: z.number() })
const streamIdRow = z.object({ stream: z.string() })
const nameRow = z.object({ name: z.string().nullable() })
const importRow = z.object({
  export_digest: z.string(),
  imported_at: z.number(),
  via: z.enum(['text', 'workspace_file']),
  caller: z.string(),
  receipt: z.string()
})

export type RunSpans = {
  /** By program instance and then by sequence. Spans of two instances have no order. */
  spans: ReadSpan[]
  /** Spans past the limit of the question. */
  unread: number
  /** Program instances that used one sequence number twice, so that their count orders nothing. */
  repeatedStreams: ReadonlySet<string>
  /** Of the whole run, whatever part of it was asked for. Null stands for a span that names none. */
  manifests: ReadonlySet<string | null>
  maps: ReadonlySet<string | null>
}

/** The spans of each approval. The caller has checked the project and holds the transaction. */
export class SpanRecords {
  constructor(
    private readonly db: DatabaseSync,
    private readonly limits: ObservationLimits
  ) {}

  /** Adds what is new. Importing the same spans again, in any order, changes no count. */
  add(approvalId: string, projectKey: string, read: ReadExport): ImportReceipt {
    const { db } = this
    let room = this.limits.projectSpans - this.heldBy(projectKey)
    const receipt: ImportReceipt = {
      accepted: 0,
      duplicate: 0,
      skipped: 0,
      rejected: 0,
      conflicts: 0,
      dropped: read.dropped,
      foreign: read.foreign,
      omitted: read.omitted
    }
    const held = db.prepare('SELECT body FROM observations WHERE approval_id = ? AND id = ?')
    const insert = db.prepare(
      `INSERT INTO observations (approval_id, id, stream, sequence, parent, body)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    const settle = db.prepare('DELETE FROM refusals WHERE approval_id = ? AND id = ?')
    const refuse = db.prepare('INSERT OR IGNORE INTO refusals VALUES (?, ?, ?)')
    const noteRefusal = (id: string, reason: RefusedReason): void => {
      if (room > 0) {
        room -= Number(refuse.run(approvalId, id, reason).changes)
      }
    }
    for (const span of read.observed) {
      const body = JSON.stringify(span)
      const known = held.get(approvalId, span.id)
      if (known) {
        const same = bodyRow.parse(known).body === body
        receipt[same ? 'duplicate' : 'conflicts'] += 1
        if (!same) {
          noteRefusal(span.id, 'revision_conflict')
        }
      } else if (room <= 0) {
        receipt.dropped += 1
      } else {
        const sequence = typeof span.sequence === 'number' ? span.sequence : null
        insert.run(approvalId, span.id, span.stream, sequence, span.parent, body)
        room += Number(settle.run(approvalId, span.id).changes) - 1
        receipt.accepted += 1
      }
    }
    for (const { id, reason } of read.refused) {
      receipt[reason === 'unsupported_version' ? 'skipped' : 'rejected'] += 1
      if (!held.get(approvalId, id)) {
        noteRefusal(id, reason)
      }
    }
    this.addStreams(approvalId, read)
    return receipt
  }

  /** Everything a project keeps counts, so refused spans can't fill the disk either. */
  heldBy(projectKey: string): number {
    const ofProject = 'approval_id IN (SELECT id FROM approvals WHERE project_key = ?)'
    return count.parse(
      this.db
        .prepare(
          `SELECT (SELECT COUNT(*) FROM observations WHERE ${ofProject})
             + (SELECT COUNT(*) FROM refusals WHERE ${ofProject}) AS total`
        )
        .get(projectKey, projectKey)
    ).total
  }

  summary(approvalId: string): ObservationSummary {
    const { db } = this
    const total = (sql: string): number => count.parse(db.prepare(sql).get(approvalId)).total
    const refused = { unsupported_version: 0, malformed_event: 0, revision_conflict: 0 }
    const reasons = db
      .prepare(
        'SELECT reason, COUNT(*) AS total FROM refusals WHERE approval_id = ? GROUP BY reason'
      )
      .all(approvalId)
    for (const row of reasons) {
      const { reason, total: refusals } = reasonRow.parse(row)
      refused[reason] = refusals
    }
    const streams = this.streams(approvalId)
    return {
      held: total('SELECT COUNT(*) AS total FROM observations WHERE approval_id = ?'),
      refused,
      missingParents: total(
        `SELECT COUNT(*) AS total FROM observations o
         WHERE o.approval_id = ? AND o.parent IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM observations p WHERE p.approval_id = o.approval_id AND p.id = o.parent)`
      ),
      streams,
      omittedStreams:
        total('SELECT COUNT(*) AS total FROM streams WHERE approval_id = ?') - streams.length,
      imports: db
        .prepare('SELECT * FROM imports WHERE approval_id = ? ORDER BY id')
        .all(approvalId)
        .map((row) => {
          const one = importRow.parse(row)
          return {
            exportDigest: one.export_digest,
            importedAt: one.imported_at,
            via: one.via,
            caller: one.caller,
            receipt: importReceipt.parse(JSON.parse(one.receipt))
          }
        })
    }
  }

  page(
    approvalId: string,
    after: string,
    limit: number
  ): { spans: ReadSpan[]; last: string | null } {
    const rows = this.db
      .prepare(
        `SELECT id, body FROM observations WHERE approval_id = ? AND id > ? ORDER BY id LIMIT ?`
      )
      .all(approvalId, after, limit + 1)
      .map((row) => spanRow.parse(row))
    const read = this.reader(approvalId)
    const spans: ReadSpan[] = []
    let size = 0
    for (const { body } of rows.slice(0, limit)) {
      size += Buffer.byteLength(body)
      if (size > PAGE_BYTES) {
        break
      }
      spans.push(read(body))
    }
    return { spans, last: spans.length < rows.length ? (spans.at(-1)?.id ?? null) : null }
  }

  /** The held ones among these, once each. */
  pick(approvalId: string, ids: readonly string[]): ReadSpan[] {
    const held = this.db.prepare('SELECT body FROM observations WHERE approval_id = ? AND id = ?')
    const read = this.reader(approvalId)
    return [...new Set(ids)].flatMap((id) => {
      const row = held.get(approvalId, id)
      return row ? [read(bodyRow.parse(row).body)] : []
    })
  }

  ofRun(approvalId: string, trace: string | undefined, limit: number): RunSpans {
    const chosen = `FROM observations WHERE approval_id = ?${
      trace === undefined ? '' : " AND json_extract(body, '$.trace') = ?"
    }`
    const values = trace === undefined ? [approvalId] : [approvalId, trace]
    const read = this.reader(approvalId)
    const spans = this.db
      .prepare(`SELECT body ${chosen} ORDER BY stream, sequence IS NULL, sequence, id LIMIT ?`)
      .all(...values, limit)
      .map((row) => read(bodyRow.parse(row).body))
    const { total } = count.parse(
      this.db.prepare(`SELECT COUNT(*) AS total ${chosen}`).get(...values)
    )
    const repeated = this.db
      .prepare(
        `SELECT DISTINCT stream FROM (
           SELECT stream FROM observations WHERE approval_id = ? AND sequence IS NOT NULL
           GROUP BY stream, sequence HAVING COUNT(*) > 1)`
      )
      .all(approvalId)
      .map((row) => streamIdRow.parse(row).stream)
    return {
      spans,
      unread: total - spans.length,
      repeatedStreams: new Set(repeated),
      manifests: this.names(approvalId, '$.manifest'),
      maps: this.names(approvalId, '$.source.map')
    }
  }

  private names(approvalId: string, field: string): Set<string | null> {
    const rows = this.db
      .prepare(
        'SELECT DISTINCT json_extract(body, ?) AS name FROM observations WHERE approval_id = ?'
      )
      .all(field, approvalId)
    return new Set(rows.map((row) => nameRow.parse(row).name))
  }

  private reader(approvalId: string): (body: string) => ReadSpan {
    const held = this.db.prepare('SELECT 1 FROM observations WHERE approval_id = ? AND id = ?')
    const isHeld = (id: string): boolean => held.get(approvalId, id) !== undefined
    return (body) => {
      const span = observedSpan.parse(JSON.parse(body))
      return { ...span, gaps: gapsOf(span, isHeld) }
    }
  }

  private addStreams(approvalId: string, { streams }: ReadExport): void {
    // Every stream needs a held span, so an export can't fill the disk with empty ones.
    const holdsSpan = this.db.prepare(
      'SELECT 1 FROM observations WHERE approval_id = ? AND stream = ? LIMIT 1'
    )
    // One program instance that contradicts itself leaves both numbers unknown.
    const add = this.db.prepare(
      `INSERT INTO streams (approval_id, id, expected, sampling) VALUES (?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET
         conflicting = conflicting
           OR COALESCE(expected <> excluded.expected, 0)
           OR COALESCE(sampling <> excluded.sampling, 0),
         expected = COALESCE(expected, excluded.expected),
         sampling = COALESCE(sampling, excluded.sampling)`
    )
    for (const { id, expected, sampling } of streams) {
      if (holdsSpan.get(approvalId, id)) {
        add.run(approvalId, id, expected, sampling)
      }
    }
  }

  private streams(approvalId: string): StreamSummary[] {
    const holes = this.db.prepare(
      `SELECT prev + 1 AS gap_from, sequence - 1 AS gap_to, COUNT(*) OVER () AS total FROM (
         SELECT sequence, LAG(sequence, 1, 0) OVER (ORDER BY sequence) AS prev FROM observations
         WHERE approval_id = ? AND stream = ? AND sequence IS NOT NULL)
       WHERE sequence > prev + 1 ORDER BY gap_from LIMIT ?`
    )
    return this.db
      .prepare(
        `SELECT id, expected, sampling, conflicting, (
           SELECT COUNT(*) FROM observations o WHERE o.approval_id = s.approval_id AND o.stream = s.id
         ) AS held FROM streams s WHERE approval_id = ? ORDER BY id LIMIT ?`
      )
      .all(approvalId, STREAMS_SHOWN)
      .map((row) => {
        const { id, expected, sampling, conflicting, held } = streamRow.parse(row)
        const declared = (value: number | null) =>
          conflicting ? { unknown: 'conflicting_values' } : (value ?? { unknown: 'not_reported' })
        const gaps = holes.all(approvalId, id, HOLES_SHOWN).map((hole) => holeRow.parse(hole))
        return {
          stream: id,
          held,
          expected: declared(expected),
          sampling: declared(sampling),
          missing: gaps.map(({ gap_from: from, gap_to: to }) => ({ from, to })),
          omittedMissing: (gaps[0]?.total ?? 0) - gaps.length
        }
      })
  }
}

function gapsOf({ parent, links }: ObservedSpan, isHeld: (id: string) => boolean) {
  const gaps: ReadSpan['gaps'] = []
  if (parent !== null && !isHeld(parent)) {
    gaps.push('missing_parent')
  }
  if (links.some((id) => !isHeld(id))) {
    gaps.push('missing_link')
  }
  return gaps
}
