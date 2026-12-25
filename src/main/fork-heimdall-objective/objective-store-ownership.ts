import { z } from 'zod'
import {
  OwnershipAssessmentSchema,
  OwnershipDecisionSchema,
  OwnershipDeclarationSchema,
  type OwnershipAssessment,
  type OwnershipDecision,
  type OwnershipDeclaration
} from '../../shared/fork-heimdall-objective/ownership-review-types'
import type Database from '../sqlite/sync-database'
import type { ObjectiveDatabase } from './objective-database'
import { runObjectiveMutation } from './objective-database-transaction'
import { parseJson } from './objective-store-data'
import { listPlanPatches } from './objective-store-plan-patches'
import { allRows, oneRow } from './objective-store-queries'

const HISTORY_MAX = 64
const DECISIONS_MAX = 128

/** What the objective started from, so its own changes can't approve themselves. */
export const OwnershipBaseSchema = z
  .object({
    mapPath: z.string().min(1),
    /** Unread JSON. The lookup validates it on every use. */
    map: z.unknown(),
    /** Null for a folder, which has no commits. */
    commit: z.string().min(1).nullable(),
    /** Evidence file digests at that point; null for a missing file. */
    files: z.record(z.string(), z.string().nullable())
  })
  .strict()
export type OwnershipBase = z.infer<typeof OwnershipBaseSchema>

/** `problem` keeps an unreadable declaration visible instead of reading it as "nothing declared". */
const StoredDeclarationSchema = z
  .object({
    declaration: OwnershipDeclarationSchema.nullable(),
    problem: z.string().min(1).nullable()
  })
  .strict()
export type StoredOwnershipDeclaration = z.infer<typeof StoredDeclarationSchema>

const StoredDecisionsSchema = z.array(OwnershipDecisionSchema)
type PlanTarget = { kind: 'revision' | 'patch'; id: string }

export class ObjectiveStoreOwnership {
  constructor(
    private readonly database: ObjectiveDatabase,
    /** The clock approvals are compared with. */
    readonly now: () => number
  ) {}

  isReadOnly(): boolean {
    return this.database.isReadOnly()
  }

  base(watcherId: string): OwnershipBase | null {
    const row = oneRow<{ payload_json: string }>(
      this.database
        .connection()
        .prepare('SELECT payload_json FROM ownership_base WHERE watcher_id = ?'),
      watcherId
    )
    return row ? parseJson(OwnershipBaseSchema, row.payload_json, 'ownership base') : null
  }

  saveBase(watcherId: string, base: OwnershipBase): void {
    runObjectiveMutation(this.database, (db) =>
      db
        .prepare(`INSERT INTO ownership_base (watcher_id, payload_json, captured_at_ms)
          VALUES (?, ?, ?) ON CONFLICT (watcher_id) DO NOTHING`)
        .run(watcherId, JSON.stringify(base), this.now())
    )
  }

  saveDeclaration(watcherId: string, target: PlanTarget, stored: StoredOwnershipDeclaration): void {
    runObjectiveMutation(this.database, (db) =>
      this.recordDeclaration(db, watcherId, target, stored)
    )
  }

  /** Joins the caller's transaction, so no plan is ever stored without what it declared. */
  recordDeclaration(
    db: Database.Database,
    watcherId: string,
    target: PlanTarget,
    stored: StoredOwnershipDeclaration
  ): void {
    db.prepare(`INSERT INTO ownership_declaration (target_kind, target_id, watcher_id, payload_json)
      VALUES (?, ?, ?, ?) ON CONFLICT (target_kind, target_id) DO NOTHING`).run(
      target.kind,
      target.id,
      watcherId,
      JSON.stringify(stored)
    )
  }

  private storedDeclaration(target: PlanTarget): StoredOwnershipDeclaration | null {
    const row = oneRow<{ payload_json: string }>(
      this.database
        .connection()
        .prepare(
          'SELECT payload_json FROM ownership_declaration WHERE target_kind = ? AND target_id = ?'
        ),
      target.kind,
      target.id
    )
    return row
      ? parseJson(StoredDeclarationSchema, row.payload_json, 'ownership declaration')
      : null
  }

  /**
   * What the plan declares now: its own entries, with those of every applied repair, and of
   * `pendingPatchId`, replacing the ones for the tasks they rewrote.
   */
  declaration(
    watcherId: string,
    revisionId: string,
    pendingPatchId?: string
  ): StoredOwnershipDeclaration | null {
    const patches = listPlanPatches(this.database, watcherId)
      .filter(
        ({ id, status, revisionId: patched }) =>
          patched === revisionId && (status === 'applied' || id === pendingPatchId)
      )
      .sort((left, right) => left.repairOrdinal - right.repairOrdinal)
    let current = this.storedDeclaration({ kind: 'revision', id: revisionId })
    for (const patch of patches) {
      const next = this.storedDeclaration({ kind: 'patch', id: patch.id })
      if (!next) {
        continue
      }
      const rewritten = new Set(next.declaration?.changes.map(({ taskKey }) => taskKey))
      const changes: OwnershipDeclaration['changes'] = [
        ...(current?.declaration?.changes ?? []).filter(({ taskKey }) => !rewritten.has(taskKey)),
        ...(next.declaration?.changes ?? [])
      ]
      current = {
        declaration:
          current?.declaration || next.declaration ? { version: 1 as const, changes } : null,
        problem: next.problem ?? current?.problem ?? null
      }
    }
    return current
  }

  /** Keeps the first time an identical assessment was made and adds up what checking it cost. */
  recordAssessment(watcherId: string, assessment: OwnershipAssessment): OwnershipAssessment {
    if (this.database.isReadOnly()) {
      return assessment
    }
    const row = runObjectiveMutation(this.database, (db) => {
      db.prepare(`INSERT INTO ownership_assessment
          (watcher_id, digest, payload_json, first_assessed_at_ms, check_ms) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (watcher_id, digest) DO UPDATE SET check_ms = check_ms + excluded.check_ms`).run(
        watcherId,
        assessment.digest,
        JSON.stringify(assessment),
        assessment.firstAssessedAtMs,
        assessment.checkMs
      )
      return oneRow<{ first_assessed_at_ms: number; check_ms: number }>(
        db.prepare(`SELECT first_assessed_at_ms, check_ms FROM ownership_assessment
          WHERE watcher_id = ? AND digest = ?`),
        watcherId,
        assessment.digest
      )
    })
    return row
      ? { ...assessment, firstAssessedAtMs: row.first_assessed_at_ms, checkMs: row.check_ms }
      : assessment
  }

  history(watcherId: string): OwnershipAssessment[] {
    return allRows<{ payload_json: string; first_assessed_at_ms: number; check_ms: number }>(
      this.database.connection().prepare(`SELECT * FROM (
          SELECT rowid AS position, payload_json, first_assessed_at_ms, check_ms
          FROM ownership_assessment WHERE watcher_id = ? ORDER BY rowid DESC LIMIT ${HISTORY_MAX}
        ) ORDER BY position`),
      watcherId
    ).map((row) => ({
      ...parseJson(OwnershipAssessmentSchema, row.payload_json, 'ownership assessment'),
      firstAssessedAtMs: row.first_assessed_at_ms,
      checkMs: row.check_ms
    }))
  }

  decisions(watcherId: string): OwnershipDecision[] {
    return allRows<{ payload_json: string }>(
      this.database.connection().prepare(`SELECT payload_json FROM ownership_decision
        WHERE watcher_id = ? ORDER BY decided_at_ms DESC LIMIT ${DECISIONS_MAX}`),
      watcherId
    )
      .toReversed()
      .flatMap((row) => parseJson(StoredDecisionsSchema, row.payload_json, 'ownership decisions'))
  }

  saveDecisions(args: {
    watcherId: string
    approvalEventId: string
    assessmentDigest: string
    decisions: readonly OwnershipDecision[]
    decidedAtMs: number
  }): void {
    runObjectiveMutation(this.database, (db) =>
      db
        .prepare(`INSERT INTO ownership_decision
          (watcher_id, approval_event_id, assessment_digest, payload_json, decided_at_ms)
          VALUES (?, ?, ?, ?, ?) ON CONFLICT (watcher_id, approval_event_id) DO NOTHING`)
        .run(
          args.watcherId,
          args.approvalEventId,
          args.assessmentDigest,
          JSON.stringify(args.decisions),
          args.decidedAtMs
        )
    )
  }

  hasDecision(watcherId: string, assessmentDigest: string): boolean {
    return (
      oneRow(
        this.database
          .connection()
          .prepare(
            'SELECT 1 FROM ownership_decision WHERE watcher_id = ? AND assessment_digest = ?'
          ),
        watcherId,
        assessmentDigest
      ) !== undefined
    )
  }
}
