import { randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { inTransaction } from '../store/index-db'
import type { Approval } from '../store/index-store'
import {
  keepMs,
  OBSERVATION_LIMITS,
  pipelineAttempt,
  QUESTION_MS,
  TOMBSTONE_MS,
  type DescribedApproval,
  type EndedReason,
  type ImportReceipt,
  type ObservationInput,
  type ObservationLimits,
  type ObservationSummary,
  type PipelineAttempt,
  type ReadSpan
} from './observation-contract'
import { bindingDigest, runBinding, type RunBinding } from './run-binding'
import type { ReadExport } from './span-export'
import { SpanRecords, type RunSpans } from './span-records'

const approvalRow = z.object({
  id: z.string(),
  project_key: z.string(),
  workspace_id: z.string().nullable(),
  binding: z.string().nullable(),
  pipeline_attempt: z.string().nullable(),
  state: z.enum(['requested', 'active', 'stopped', 'declined', 'erased']),
  asked: z.number(),
  keep_ms: z.number(),
  requested_at: z.number(),
  approved_at: z.number().nullable(),
  expires_at: z.number(),
  ended_because: z.enum(['requested', 'expired', 'workspace_gone']).nullable(),
  revision: z.number()
})
type ApprovalRow = z.infer<typeof approvalRow>

const checkpointRow = z.object({ busy: z.number() })
const countRow = z.object({ total: z.number() })

/** Raised while deleted bytes can still be in the file or its log. */
const SCRUB = 'scrub'

export type StoredApproval = Omit<ApprovalRow, 'binding' | 'pipeline_attempt'> & {
  binding: RunBinding | null
  pipelineAttempt: PipelineAttempt | null
}

export type Delivery = { exportDigest: string; via: 'text' | 'workspace_file'; caller: string }

function stored(row: unknown): StoredApproval {
  const { binding, pipeline_attempt: attempt, ...rest } = approvalRow.parse(row)
  return {
    ...rest,
    binding: binding === null ? null : runBinding.parse(JSON.parse(binding)),
    pipelineAttempt: attempt === null ? null : pipelineAttempt.parse(JSON.parse(attempt))
  }
}

/** Keeps approvals and the spans imported under them. Nothing is readable without its approval. */
export class ObservationStore {
  private readonly records: SpanRecords

  constructor(
    private readonly db: DatabaseSync,
    private readonly limits: ObservationLimits = OBSERVATION_LIMITS,
    private readonly now: () => number = Date.now
  ) {
    this.records = new SpanRecords(db, limits)
  }

  /** The approval for a run, or a new one the owner has yet to give. Null when there are too many. */
  request(
    projectKey: string,
    {
      binding,
      keepDays,
      pipelineAttempt: attempt
    }: Pick<ObservationInput<'request_observations'>, 'binding' | 'keepDays' | 'pipelineAttempt'>
  ): StoredApproval | null {
    const digest = bindingDigest(projectKey, binding)
    const known = this.db
      .prepare('SELECT * FROM approvals WHERE project_key = ? AND binding_digest = ?')
      .get(projectKey, digest)
    if (known) {
      return this.crossReference(stored(known), attempt)
    }
    const open = countRow.parse(
      this.db
        .prepare(
          "SELECT COUNT(*) AS total FROM approvals WHERE project_key = ? AND state <> 'erased'"
        )
        .get(projectKey)
    )
    if (open.total >= this.limits.projectApprovals) {
      return null
    }
    const now = this.now()
    const row = this.db
      .prepare(
        `INSERT INTO approvals (id, project_key, workspace_id, binding, binding_digest,
           pipeline_attempt, state, keep_ms, requested_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, 'requested', ?, ?, ?) RETURNING *`
      )
      .get(
        // Random, so an answer the host still remembers can't approve what is asked again later.
        randomBytes(16).toString('hex'),
        projectKey,
        binding.workspaceId,
        JSON.stringify(binding),
        digest,
        attempt ? JSON.stringify(attempt) : null,
        keepMs(keepDays),
        now,
        now + QUESTION_MS
      )
    return stored(row)
  }

  /** The first attempt a run was said to belong to stays, so a later caller can't move it. */
  private crossReference(row: StoredApproval, attempt?: PipelineAttempt): StoredApproval {
    if (!attempt || row.pipelineAttempt || row.binding === null) {
      return row
    }
    this.db
      .prepare('UPDATE approvals SET pipeline_attempt = ? WHERE id = ?')
      .run(JSON.stringify(attempt), row.id)
    return { ...row, pipelineAttempt: attempt }
  }

  approval(projectKey: string, id: string): StoredApproval | null {
    const row = this.db
      .prepare('SELECT * FROM approvals WHERE project_key = ? AND id = ?')
      .get(projectKey, id)
    return row ? stored(row) : null
  }

  approvals(projectKey: string): StoredApproval[] {
    return this.db
      .prepare('SELECT * FROM approvals WHERE project_key = ? ORDER BY requested_at, id')
      .all(projectKey)
      .map(stored)
  }

  describe(row: StoredApproval): DescribedApproval {
    return {
      approvalId: row.id,
      state: row.state,
      binding: row.binding,
      pipelineAttempt: row.pipelineAttempt,
      requestedAt: row.requested_at,
      approvedAt: row.approved_at,
      expiresAt: row.expires_at,
      ...(row.state === 'erased'
        ? {
            erased: {
              because: row.ended_because ?? 'requested',
              deletion: this.isScrubbing() ? ('pending' as const) : ('done' as const)
            }
          }
        : {})
    }
  }

  /** Applies the owner's answer to a question that is still open here. */
  answer(projectKey: string, id: string, approved: boolean): void {
    const now = this.now()
    this.db
      .prepare(
        approved
          ? `UPDATE approvals SET state = 'active', approved_at = ?, expires_at = ? + keep_ms
             WHERE project_key = ? AND id = ? AND state = 'requested'`
          : // The digest stays, so the same question isn't put to the owner again at once.
            `UPDATE approvals SET state = 'declined', binding = NULL,
               pipeline_attempt = NULL, workspace_id = NULL, requested_at = ?, expires_at = ? + ${QUESTION_MS}
             WHERE project_key = ? AND id = ? AND state = 'requested'`
      )
      .run(now, now, projectKey, id)
  }

  /** Whether the host still shows the question of this approval or waits to have its answer confirmed. */
  setAsked(id: string, asked: boolean): void {
    this.db.prepare('UPDATE approvals SET asked = ? WHERE id = ?').run(asked ? 1 : 0, id)
  }

  /** Ends importing. What was imported stays readable until it expires or is erased. */
  stop(projectKey: string, id: string): void {
    this.db
      .prepare(
        `UPDATE approvals SET state = 'stopped'
         WHERE project_key = ? AND id = ? AND state IN ('requested', 'active')`
      )
      .run(projectKey, id)
  }

  /** From here on nothing can be read or imported, also when the disk has to wait. */
  erase(projectKey: string, id: string): void {
    inTransaction(this.db, () => {
      const row = this.approval(projectKey, id)
      if (row && row.state !== 'erased' && row.state !== 'declined') {
        this.end(id, 'requested')
      }
    })
    this.scrub()
  }

  /** Keeps one export, or null when its approval ended while the export was read. */
  record(
    projectKey: string,
    id: string,
    { exportDigest, via, caller }: Delivery,
    read: ReadExport
  ): ImportReceipt | 'too_many_exports' | null {
    return inTransaction(this.db, () => {
      const approval = this.approval(projectKey, id)
      if (approval?.state !== 'active' || approval.expires_at <= this.now()) {
        return null
      }
      const others = countRow.parse(
        this.db
          .prepare(
            'SELECT COUNT(*) AS total FROM imports WHERE approval_id = ? AND export_digest <> ?'
          )
          .get(id, exportDigest)
      )
      if (others.total >= this.limits.approvalExports) {
        return 'too_many_exports'
      }
      const receipt = this.records.add(id, projectKey, read)
      this.db
        .prepare(
          `INSERT INTO imports (approval_id, export_digest, imported_at, via, caller, receipt)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT DO UPDATE SET imported_at = excluded.imported_at, via = excluded.via,
             caller = excluded.caller, receipt = excluded.receipt`
        )
        .run(id, exportDigest, this.now(), via, caller, JSON.stringify(receipt))
      if (receipt.accepted > 0) {
        this.db.prepare('UPDATE approvals SET revision = revision + 1 WHERE id = ?').run(id)
      }
      return receipt
    })
  }

  held(projectKey: string): number {
    return this.records.heldBy(projectKey)
  }

  summary(id: string): ObservationSummary {
    return this.records.summary(id)
  }

  page(id: string, after: string, limit: number): ReturnType<SpanRecords['page']> {
    return this.records.page(id, after, limit)
  }

  pick(id: string, spans: readonly string[]): ReadSpan[] {
    return this.records.pick(id, spans)
  }

  run(
    id: string,
    trace: string | undefined,
    limit: number
  ): RunSpans & { summary: ObservationSummary } {
    return { ...this.records.ofRun(id, trace, limit), summary: this.records.summary(id) }
  }

  /** Drops everything outside today's grants or past its time, and finishes earlier deletions. */
  purge(approval: Approval): void {
    const now = this.now()
    const rows = this.db.prepare('SELECT * FROM approvals').all().map(stored)
    const revoked = rows.filter((row) => !approval.has(row.project_key))
    const granted = rows.filter((row) => approval.has(row.project_key))
    const forgotten = granted.filter(
      ({ state, expires_at: until }) => until <= now && (state === 'erased' || state === 'declined')
    )
    const ended = granted.flatMap((row): [StoredApproval, EndedReason][] => {
      const { state, workspace_id: workspace, project_key: project, expires_at: until } = row
      if (state === 'erased' || state === 'declined') {
        return []
      }
      const gone = workspace === null || !approval.get(project)?.has(workspace)
      return gone ? [[row, 'workspace_gone']] : until <= now ? [[row, 'expired']] : []
    })
    if (revoked.length + forgotten.length + ended.length > 0) {
      inTransaction(this.db, () => {
        for (const { id } of [...revoked, ...forgotten]) {
          this.db.prepare('DELETE FROM approvals WHERE id = ?').run(id)
        }
        for (const [{ id }, reason] of ended) {
          this.end(id, reason)
        }
        this.startScrub()
      })
    }
    this.scrub()
  }

  close(): void {
    this.db.close()
  }

  private end(id: string, reason: EndedReason): void {
    for (const table of ['observations', 'refusals', 'streams', 'imports']) {
      this.db.prepare(`DELETE FROM ${table} WHERE approval_id = ?`).run(id)
    }
    // An empty row stays for a while, so a late import or read learns why there is nothing.
    this.db
      .prepare(
        `UPDATE approvals SET state = 'erased', ended_because = ?, binding = NULL,
           binding_digest = NULL, pipeline_attempt = NULL, workspace_id = NULL, expires_at = ? WHERE id = ?`
      )
      .run(reason, this.now() + TOMBSTONE_MS, id)
    // Asking and erasing in turn may not grow the list without end.
    this.db
      .prepare(
        `DELETE FROM approvals WHERE id IN (
           SELECT id FROM approvals WHERE state = 'erased'
             AND project_key = (SELECT project_key FROM approvals WHERE id = ?)
           ORDER BY expires_at DESC LIMIT -1 OFFSET ?)`
      )
      .run(id, this.limits.projectApprovals)
    this.startScrub()
  }

  private startScrub(): void {
    this.db.prepare('INSERT OR REPLACE INTO meta VALUES (?, 1)').run(SCRUB)
  }

  private isScrubbing(): boolean {
    return this.db.prepare('SELECT 1 FROM meta WHERE key = ?').get(SCRUB) !== undefined
  }

  /** Rewrites the file, whose log can hold deleted rows until every reader has let go of it. */
  private scrub(): void {
    if (!this.isScrubbing()) {
      return
    }
    try {
      // `secure_delete` misses the copies that are left when rows move between pages.
      this.db.exec('VACUUM')
    } catch {
      // Without the lock or the room for it, the deletion stays pending and is tried again.
      return
    }
    const { busy } = checkpointRow.parse(this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get())
    if (busy === 0) {
      this.db.prepare('DELETE FROM meta WHERE key = ?').run(SCRUB)
    }
  }
}
