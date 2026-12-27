import { z } from 'zod'
import { ReferenceRefusal } from '../reference-refusal'
import { OWNING_HOST } from '../resource-entry'
import type { StoreScope } from './resources-db'

const RECEIPT_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000

const receiptSchema = z.object({
  request_digest: z.string(),
  subject_id: z.string(),
  outcome: z.enum([
    'saved',
    'exists',
    'renamed',
    'relinked',
    'annotated',
    'pinned',
    'unpinned',
    'shared',
    'kept',
    'linked',
    'unlinked',
    'created',
    'deleted',
    'added',
    'updated',
    'moved',
    'removed',
    'proposed',
    'accepted',
    'declined',
    'deleted_suggestion',
    'copied',
    'policy_set',
    'default_set',
    'policy_cleared'
  ])
})

/** `digest` covers the whole request, so a retry is told apart from a reused ID. */
export type Operation = { operationId: string; digest: string }
export type Receipt = { subjectId: string; outcome: z.infer<typeof receiptSchema>['outcome'] }

export class OperationReceipts {
  private readonly scope: StoreScope

  constructor(scope: StoreScope) {
    this.scope = scope
  }

  /** Applies an operation once. A retry skips `apply` and describes what the first one did. */
  perform<T>(operation: Operation, apply: () => Receipt, describe: (receipt: Receipt) => T): T {
    const earlier = this.find(operation)
    if (earlier) {
      return describe(earlier)
    }
    const receipt = apply()
    this.record(operation, receipt)
    return describe(receipt)
  }

  private find({ operationId, digest }: Operation): Receipt | null {
    const row = this.scope.db
      .prepare(
        `SELECT request_digest, subject_id, outcome FROM receipts
         WHERE host_id = ? AND project_key = ? AND operation_id = ?`
      )
      .get(OWNING_HOST, this.scope.projectKey, operationId)
    if (!row) {
      return null
    }
    const receipt = receiptSchema.parse(row)
    if (receipt.request_digest !== digest) {
      throw new ReferenceRefusal('operation_reused')
    }
    return { subjectId: receipt.subject_id, outcome: receipt.outcome }
  }

  /** Keeps IDs and a digest only, so a removed resource leaves nothing readable behind. */
  private record({ operationId, digest }: Operation, { subjectId, outcome }: Receipt): void {
    const { db, projectKey, now } = this.scope
    const at = now()
    db.prepare('DELETE FROM receipts WHERE host_id = ? AND project_key = ? AND created_at < ?').run(
      OWNING_HOST,
      projectKey,
      at - RECEIPT_LIFETIME_MS
    )
    db.prepare(
      `INSERT INTO receipts(host_id, project_key, operation_id, request_digest, subject_id,
         outcome, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(OWNING_HOST, projectKey, operationId, digest, subjectId, outcome, at)
  }
}
