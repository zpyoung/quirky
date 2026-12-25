import { z } from 'zod'
import type { ArtifactsGetResult } from '../contracts/pipelines-exports-v2'
import type { ArtifactRef } from '../contracts/replay-records-v2'
import { HIDDEN_REPORT_ID } from '../engine/reviewer-report-id'
import { redactDiagnostic } from '../history/usage-cost-rollup'
import { sha256Hex, type PipelinesDb } from '../store/pipelines-db'
import { DAY_MS, readReplaySettings } from './replay-settings'

export const MAX_ARTIFACT_BYTES = 256 * 1024
// Base64 of this stays under the 64 KiB a plugin request may answer with.
const CHUNK_BYTES = 33_000

const artifactRow = z.object({
  artifact_id: z.string(),
  run_id: z.string(),
  kind: z.string(),
  audience: z.enum(['worker', 'audit']),
  state: z.enum(['available', 'pending', 'unavailable', 'expired', 'deleted']),
  reason: z.string().nullable(),
  digest: z.string().nullable(),
  bytes: z.number().nullable(),
  redacted: z.number().nullable(),
  body: z.string().nullable(),
  created_at: z.number(),
  expires_at: z.number()
})
type ArtifactRow = z.infer<typeof artifactRow>

export const diffSourceSchema = z.strictObject({
  workspaceId: z.string(),
  hostId: z.string(),
  from: z.string(),
  head: z.string()
})
export type DiffSource = z.infer<typeof diffSourceSchema>

const waitingDiffRows = z.array(
  z.object({
    artifact_id: z.string(),
    run_id: z.string(),
    source_json: z.string(),
    tries: z.number()
  })
)

type ArtifactOwner = {
  projectKey: string
  runId: string
  kind: string
  /** What the body belongs to in the run, so saving it again finds the first one. */
  owner: string
}

function artifactId({ projectKey, runId, kind, owner }: ArtifactOwner): string {
  return `art_${sha256Hex(JSON.stringify([projectKey, runId, kind, owner])).slice(0, 32)}`
}

function toRef(row: ArtifactRow): ArtifactRef {
  return {
    id: row.artifact_id,
    kind: row.kind,
    audience: row.audience,
    digest: row.digest,
    bytes: row.bytes,
    redacted: row.redacted === null ? null : row.redacted === 1
  }
}

/**
 * The bodies a run refers to, kept in this project's database only while the owner allows it.
 * A body is redacted before it is hashed or saved. What was not kept still has a row that says why.
 */
export class ArtifactStore {
  constructor(
    private readonly store: PipelinesDb,
    private readonly nowMs: () => number = () => Date.now()
  ) {}

  keepsContent(projectKey: string): boolean {
    return readReplaySettings(this.store, projectKey).keepContent
  }

  /** Joins the caller's transaction, so a record never refers to a body that was not saved. */
  put<Audience extends ArtifactRef['audience']>(
    owner: ArtifactOwner & { audience: Audience },
    body: string | object
  ): ArtifactRef & { audience: Audience } {
    const id = artifactId(owner)
    const { audience } = owner
    const saved = this.row(owner.projectKey, id)
    if (saved) {
      return { ...toRef(saved), audience }
    }
    const kept = this.prepare(owner.projectKey, body)
    this.insert(owner, id, kept)
    return {
      id,
      kind: owner.kind,
      audience,
      digest: kept.digest,
      bytes: kept.bytes,
      redacted: kept.redacted
    }
  }

  /** Saves the intent to read a diff; `finishDiff` fills it in, or says why it can't. */
  expectDiff(owner: Omit<ArtifactOwner, 'kind'>, source: DiffSource): ArtifactRef {
    const diff = { ...owner, kind: 'diff', audience: 'audit' as const }
    const id = artifactId(diff)
    const saved = this.row(owner.projectKey, id)
    if (saved) {
      return toRef(saved)
    }
    this.insert(
      diff,
      id,
      {
        state: 'pending',
        reason: null,
        digest: null,
        bytes: null,
        redacted: null,
        body: null
      },
      source
    )
    return {
      id,
      kind: 'diff',
      audience: 'audit',
      digest: null,
      bytes: null,
      redacted: null
    }
  }

  waitingDiffs(projectKey: string, limit: number) {
    return waitingDiffRows
      .parse(
        this.store.db
          .prepare(
            `SELECT artifact_id, run_id, source_json, tries FROM run_artifacts
             WHERE project_key = ? AND state = 'pending' ORDER BY tries, created_at LIMIT ?`
          )
          .all(projectKey, limit)
      )
      .map((row) => ({
        id: row.artifact_id,
        runId: row.run_id,
        tries: row.tries,
        source: diffSourceSchema.parse(JSON.parse(row.source_json))
      }))
  }

  finishDiff(
    projectKey: string,
    id: string,
    outcome:
      | { state: 'read'; body: string }
      | { state: 'retry' }
      | { state: 'unavailable'; reason: string }
  ): void {
    this.store.transaction(() => {
      if (outcome.state === 'retry') {
        this.store.db
          .prepare(
            `UPDATE run_artifacts SET tries = tries + 1
             WHERE project_key = ? AND artifact_id = ? AND state = 'pending'`
          )
          .run(projectKey, id)
        return
      }
      const kept =
        outcome.state === 'read'
          ? this.prepare(projectKey, outcome.body)
          : {
              state: 'unavailable',
              reason: outcome.reason,
              digest: null,
              bytes: null,
              redacted: null,
              body: null
            }
      this.store.db
        .prepare(
          `UPDATE run_artifacts
           SET state = ?, reason = ?, digest = ?, bytes = ?, redacted = ?, body = ?
           WHERE project_key = ? AND artifact_id = ? AND state = 'pending'`
        )
        .run(
          kept.state,
          kept.reason,
          kept.digest,
          kept.bytes,
          kept.redacted === null ? null : Number(kept.redacted),
          kept.body,
          projectKey,
          id
        )
    })
  }

  /** Null when this project has no such artifact, whoever else has it. */
  read(projectKey: string, id: string, offset: number): ArtifactsGetResult | null {
    const row = this.row(projectKey, id)
    if (!row) {
      return null
    }
    const artifact = toRef(row)
    const reason = this.unavailableReason(row)
    if (reason !== null || row.body === null) {
      return { state: 'unavailable', artifact, reason: reason ?? 'altered' }
    }
    const bytes = Buffer.from(row.body, 'utf8')
    const end = Math.min(bytes.length, offset + CHUNK_BYTES)
    return {
      state: 'available',
      artifact,
      expiresAt: new Date(row.expires_at).toISOString(),
      offset,
      base64: bytes.subarray(offset, end).toString('base64'),
      nextOffset: end < bytes.length ? end : null
    }
  }

  /** Each of the run's bodies with why it can't be read, or null when it can. */
  availability(projectKey: string, runId: string) {
    return z
      .array(artifactRow)
      .parse(
        this.store.db
          .prepare('SELECT * FROM run_artifacts WHERE project_key = ? AND run_id = ?')
          .all(projectKey, runId)
      )
      .map((row) => ({ artifact: toRef(row), reason: this.unavailableReason(row) }))
  }

  usage(projectKey: string): { count: number; bytes: number } {
    return z.object({ count: z.number(), bytes: z.number() }).parse(
      this.store.db
        .prepare(
          `SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM run_artifacts
           WHERE project_key = ? AND state = 'available' AND expires_at > ?`
        )
        .get(projectKey, this.nowMs())
    )
  }

  /** Removes the bodies and leaves rows that say so; the run's facts stay. */
  deleteContent(projectKey: string): void {
    this.erase('deleted', "project_key = ? AND state IN ('available', 'pending')", projectKey)
    // `secure_delete` misses the copies that are left when rows move between pages.
    this.store.db.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE)')
  }

  purgeExpired(): void {
    this.erase('expired', "expires_at <= ? AND state IN ('available', 'pending')", this.nowMs())
  }

  private erase(state: 'deleted' | 'expired', where: string, value: string | number): void {
    const erased = this.store.transaction(
      () =>
        this.store.db
          .prepare(
            `UPDATE run_artifacts SET state = '${state}', body = NULL, source_json = NULL
             WHERE ${where}`
          )
          .run(value).changes
    )
    if (erased > 0) {
      this.store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    }
  }

  private unavailableReason(row: ArtifactRow): string | null {
    if (row.state === 'unavailable') {
      return row.reason ?? 'not_captured'
    }
    if (row.state !== 'available') {
      return row.state
    }
    if (row.expires_at <= this.nowMs()) {
      return 'expired'
    }
    return row.body !== null && sha256Hex(row.body) === row.digest ? null : 'altered'
  }

  private prepare(projectKey: string, content: string | object) {
    const input = typeof content === 'string' ? content : JSON.stringify(content)
    // Text by text first, so a secret that runs to the end of one can't take the rest of the JSON.
    const clean =
      typeof content === 'string'
        ? input
        : JSON.stringify(content, (_key, value: unknown) =>
            typeof value === 'string' ? redactDiagnostic(value, Number.POSITIVE_INFINITY) : value
          )
    const body = redactDiagnostic(clean, Number.POSITIVE_INFINITY)
    const bytes = Buffer.byteLength(body, 'utf8')
    const redacted = body !== input || input.includes(HIDDEN_REPORT_ID)
    const facts = { digest: sha256Hex(body), bytes, redacted }
    if (!this.keepsContent(projectKey)) {
      return { state: 'unavailable', reason: 'not_captured', ...facts, body: null }
    }
    return bytes > MAX_ARTIFACT_BYTES
      ? { state: 'unavailable', reason: 'too_large', ...facts, body: null }
      : { state: 'available', reason: null, ...facts, body }
  }

  private row(projectKey: string, id: string): ArtifactRow | null {
    const row = this.store.db
      .prepare('SELECT * FROM run_artifacts WHERE project_key = ? AND artifact_id = ?')
      .get(projectKey, id)
    return row ? artifactRow.parse(row) : null
  }

  private insert(
    owner: ArtifactOwner & { audience: ArtifactRef['audience'] },
    id: string,
    kept: {
      state: string
      reason: string | null
      digest: string | null
      bytes: number | null
      redacted: boolean | null
      body: string | null
    },
    source?: DiffSource
  ): void {
    const createdAt = this.nowMs()
    const { retentionDays } = readReplaySettings(this.store, owner.projectKey)
    this.store.db
      .prepare(
        `INSERT INTO run_artifacts(
           project_key, artifact_id, run_id, kind, audience, state, reason,
           digest, bytes, redacted, body, source_json, created_at, expires_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        owner.projectKey,
        id,
        owner.runId,
        owner.kind,
        owner.audience,
        kept.state,
        kept.reason,
        kept.digest,
        kept.bytes,
        kept.redacted === null ? null : Number(kept.redacted),
        kept.body,
        source ? JSON.stringify(source) : null,
        createdAt,
        createdAt + retentionDays * DAY_MS
      )
  }
}
