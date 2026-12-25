import { z } from 'zod'
import {
  RequirementResultsError,
  RequirementVerdictSchema,
  RequirementEvidenceSchema,
  RequirementVerificationStateSchema,
  requirementVerificationFor,
  type RequirementResult,
  type RequirementVerificationState
} from '../../shared/fork-heimdall-objective/requirement-verification'
import type { CheckResult, CheckStatus } from '../../packages/plugin-sdk/check-results'
import type Database from '../sqlite/sync-database'
import { objectiveResultDigest } from './execution-context'
import type { ObjectiveDatabase } from './objective-database'
import { runObjectiveMutation } from './objective-database-transaction'
import { parseJson } from './objective-store-data'
import { allRows, oneRow } from './objective-store-queries'
import { readApprovedRequirements } from './objective-store-requirement-mappings'
import {
  requirementCheckExpectation,
  requirementInputDigest,
  requirementInputScope,
  type RequirementTree
} from './requirement-check-inputs'

const REQUIREMENT_VERDICTS_READ_MAX = 4_096
const WHOLE_TREE = ['**']

const RequirementVerificationRequestSchema = z
  .object({
    version: z.literal(1),
    approvedRevision: z.number().int().min(1),
    planRevisionId: z.string().min(1),
    treeDigest: z.string().min(1),
    member: z.object({ key: z.string(), host: z.string() }).strict(),
    configDigest: z.string().nullable(),
    environment: z.string().nullable(),
    requirements: z.array(
      z
        .object({
          id: z.string(),
          digest: z.string(),
          testDigest: z.string(),
          taskTerritory: z.array(z.string()).nullable(),
          attempt: z.number().int().min(1)
        })
        .strict()
    )
  })
  .strict()
export type RequirementVerificationRequest = z.infer<typeof RequirementVerificationRequestSchema>

const RequirementVerdictPayloadSchema = z
  .object({
    version: z.literal(1),
    verdict: RequirementVerdictSchema,
    reason: z.string(),
    cause: z.string().nullable(),
    evidence: z.array(RequirementEvidenceSchema),
    scope: z.array(z.string()),
    /** Arrived after the workspace moved on: kept as history, never as proof. */
    late: z.boolean(),
    /** A CheckResult, validated by the shared applicability check whenever it is judged. */
    result: z.unknown()
  })
  .strict()

export type RequirementVerdictRecord = z.infer<typeof RequirementVerdictPayloadSchema> & {
  attemptFingerprint: string
  requirementId: string
  observedAtMs: number
}

/** Opaque to readers: it names one stored answer, and only this store can turn it back into one. */
export function requirementEvidenceId({
  attemptFingerprint,
  requirementId
}: Pick<RequirementVerdictRecord, 'attemptFingerprint' | 'requirementId'>): string {
  return objectiveResultDigest(['requirement-evidence', attemptFingerprint, requirementId])
}

export type RequirementVerificationRun = {
  attemptFingerprint: string
  request: RequirementVerificationRequest
  status: 'requested' | 'recorded' | 'rejected'
  dispatchId: string | null
  detail: string | null
}

const STATUS_BY_VERDICT = {
  met: ['passed', null],
  partial: ['failed', 'requirement_partial'],
  missing: ['failed', 'requirement_missing'],
  unverified: ['unavailable', 'requirement_unverified']
} as const satisfies Record<RequirementResult['verdict'], readonly [CheckStatus, string | null]>

const LATE_STATUS = ['unavailable', 'inputs_changed_during_review'] as const

function verdictPayload(
  request: RequirementVerificationRequest,
  requirement: RequirementVerificationRequest['requirements'][number],
  declared: Pick<RequirementResult, 'verdict' | 'reason' | 'evidence' | 'inputs' | 'cause'>,
  tree: RequirementTree,
  observedAtMs: number
): z.infer<typeof RequirementVerdictPayloadSchema> {
  const late = requirementInputDigest(tree, WHOLE_TREE) !== request.treeDigest
  const scope = late
    ? WHOLE_TREE
    : [...requirementInputScope(declared, requirement.taskTerritory, tree)]
  const [status, reason] = late ? LATE_STATUS : STATUS_BY_VERDICT[declared.verdict]
  const result: CheckResult = {
    ...requirementCheckExpectation(requirement.id, requirement, request, {
      kind: 'folder-manifest',
      manifest: late ? request.treeDigest : requirementInputDigest(tree, scope)
    }),
    status,
    reason,
    observedAt: new Date(observedAtMs).toISOString(),
    evidence: declared.evidence.map((entry, index) => ({
      id: `evidence-${index + 1}`,
      digest: objectiveResultDigest(entry)
    }))
  }
  return {
    version: 1,
    verdict: declared.verdict,
    reason: declared.reason,
    cause: declared.cause ?? null,
    evidence: declared.evidence,
    scope,
    late,
    result
  }
}

/** What an independent reviewer was asked about an integrated workspace, and what it answered. */
export class ObjectiveStoreRequirementVerification {
  constructor(private readonly database: ObjectiveDatabase) {}

  /** Recorded before the reviewer starts, so its answer is always held to what it was asked. */
  request(args: {
    attemptFingerprint: string
    watcherId: string
    request: RequirementVerificationRequest
    requestedAtMs: number
  }): void {
    const request = RequirementVerificationRequestSchema.parse(args.request)
    runObjectiveMutation(this.database, (db) => {
      db.prepare(
        `INSERT INTO requirement_verification_run
           (attempt_fingerprint, watcher_id, request_json, status, requested_at_ms)
         VALUES (?, ?, ?, 'requested', ?)
         ON CONFLICT (attempt_fingerprint) DO UPDATE SET
           request_json = excluded.request_json, requested_at_ms = excluded.requested_at_ms
         WHERE status = 'requested'`
      ).run(args.attemptFingerprint, args.watcherId, JSON.stringify(request), args.requestedAtMs)
    })
  }

  run(attemptFingerprint: string): RequirementVerificationRun | null {
    const row = oneRow<{
      request_json: string
      status: RequirementVerificationRun['status']
      dispatch_id: string | null
      detail: string | null
    }>(
      this.database
        .connection()
        .prepare(
          'SELECT request_json, status, dispatch_id, detail FROM requirement_verification_run WHERE attempt_fingerprint = ?'
        ),
      attemptFingerprint
    )
    return row
      ? {
          attemptFingerprint,
          request: parseJson(
            RequirementVerificationRequestSchema,
            row.request_json,
            'requirement verification request'
          ),
          status: row.status,
          dispatchId: row.dispatch_id,
          detail: row.detail
        }
      : null
  }

  /** The first answer stands. An answer nobody could read leaves every ID it was asked about open. */
  record(args: {
    run: RequirementVerificationRun
    dispatchId: string
    results: ReadonlyMap<string, RequirementResult> | RequirementResultsError
    tree: RequirementTree
    observedAtMs: number
    completedAtMs: number
  }): void {
    const { run, results } = args
    const rejected = results instanceof RequirementResultsError
    runObjectiveMutation(this.database, (db) => {
      const settled = db
        .prepare(
          `UPDATE requirement_verification_run
           SET status = ?, dispatch_id = ?, detail = ?, completed_at_ms = ?
           WHERE attempt_fingerprint = ? AND status = 'requested'`
        )
        .run(
          rejected ? 'rejected' : 'recorded',
          args.dispatchId,
          rejected ? results.message : null,
          args.completedAtMs,
          run.attemptFingerprint
        )
      if (settled.changes === 0) {
        return
      }
      const insert = db.prepare(`INSERT INTO requirement_verdict
        (attempt_fingerprint, requirement_id, watcher_id, payload_json, observed_at_ms)
        VALUES (?, ?, ?, ?, ?)`)
      for (const requirement of run.request.requirements) {
        const declared = (rejected ? undefined : results.get(requirement.id)) ?? {
          verdict: 'unverified' as const,
          reason: rejected
            ? 'The review answer could not be read.'
            : 'The review did not report on this requirement.',
          evidence: []
        }
        insert.run(
          run.attemptFingerprint,
          requirement.id,
          run.request.member.key,
          JSON.stringify(
            verdictPayload(run.request, requirement, declared, args.tree, args.observedAtMs)
          ),
          args.observedAtMs
        )
      }
    })
  }

  /** Whether any review was ever recorded. Without one, the workspace needs no reading. */
  hasVerdicts(watcherId: string): boolean {
    return (
      oneRow(
        this.database
          .connection()
          .prepare('SELECT requirement_id FROM requirement_verdict WHERE watcher_id = ? LIMIT 1'),
        watcherId
      ) !== undefined
    )
  }

  /** Newest first. */
  verdicts(watcherId: string): RequirementVerdictRecord[] {
    return allRows<{
      attempt_fingerprint: string
      requirement_id: string
      payload_json: string
      observed_at_ms: number
    }>(
      this.database.connection()
        .prepare(`SELECT attempt_fingerprint, requirement_id, payload_json, observed_at_ms
        FROM requirement_verdict WHERE watcher_id = ?
        ORDER BY observed_at_ms DESC, rowid DESC LIMIT ?`),
      watcherId,
      REQUIREMENT_VERDICTS_READ_MAX
    ).map((row) => ({
      ...parseJson(RequirementVerdictPayloadSchema, row.payload_json, 'requirement verdict'),
      attemptFingerprint: row.attempt_fingerprint,
      requirementId: row.requirement_id,
      observedAtMs: row.observed_at_ms
    }))
  }

  /** Kept so a reader that cannot look at the workspace still tells a current pass from an old one. */
  saveState(watcherId: string, state: RequirementVerificationState): void {
    const comparable = (value: RequirementVerificationState | null): string =>
      JSON.stringify(value && { ...value, asOfMs: 0 })
    if (comparable(readState(this.database.connection(), watcherId)) === comparable(state)) {
      return
    }
    runObjectiveMutation(this.database, (db) => {
      db.prepare(
        `INSERT INTO requirement_verification_state (watcher_id, payload_json) VALUES (?, ?)
         ON CONFLICT (watcher_id) DO UPDATE SET payload_json = excluded.payload_json`
      ).run(watcherId, JSON.stringify(RequirementVerificationStateSchema.parse(state)))
    })
  }

  /** The last comparison, read against the scope approved now. Null before anything is approved. */
  state(watcherId: string): RequirementVerificationState | null {
    const db = this.database.connection()
    const approved = readApprovedRequirements(db, watcherId)
    return approved ? requirementVerificationFor(approved, readState(db, watcherId)) : null
  }
}

function readState(db: Database.Database, watcherId: string): RequirementVerificationState | null {
  const row = oneRow<{ payload_json: string }>(
    db.prepare('SELECT payload_json FROM requirement_verification_state WHERE watcher_id = ?'),
    watcherId
  )
  return row
    ? parseJson(RequirementVerificationStateSchema, row.payload_json, 'requirement verification')
    : null
}
