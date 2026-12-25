import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  BOT_ASSIGNMENT_ACTIONS,
  BOT_ASSIGNMENT_EVIDENCE_KINDS,
  BOT_ASSIGNMENT_KINDS,
  BOT_ASSIGNMENT_STATES,
  BOT_ASSIGNMENT_VERDICTS,
  botAssignmentEvidenceRefSchema,
  type BotAssignmentEvidence,
  type BotAssignmentResult,
  type BotAssignmentState
} from '../../shared/bots/bot-assignment-types'
import { prKeyFromRef } from '../../shared/bots/bot-pr-events'
import type Database from '../sqlite/sync-database'
import { BotAssignmentWorkerRows, field } from './bot-assignment-worker-rows'
import { botTriggerSchema, type BotTrigger } from './bot-trigger-queue'
import { parseJson } from './bot-side-store'

const executorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('bot'), botId: z.string().min(1) }),
  z.object({ kind: z.literal('worker'), agent: z.string().min(1) }),
  z.object({ kind: z.literal('native') })
])

/** What never changes once an assignment is open, plus the head commit it follows. */
const assignmentBodySchema = z.looseObject({
  assignmentId: z.string(),
  botId: z.string(),
  itemId: z.string(),
  title: z.string(),
  kind: z.enum(BOT_ASSIGNMENT_KINDS),
  executor: executorSchema,
  owner: z.string(),
  workstreamId: z.string().nullable(),
  parentAssignmentId: z.string().nullable(),
  rootAssignmentId: z.string(),
  depth: z.number().int().min(0),
  acceptance: z.array(z.string()),
  permittedActions: z.array(z.enum(BOT_ASSIGNMENT_ACTIONS)),
  deadlineAt: z.number().nullable(),
  budgetRef: z.string().nullable(),
  reviewOf: z.string().nullable(),
  createdAt: z.number(),
  headSha: z.string().nullable(),
  /** Commits this attempt's head moved past; a result naming one is out of date. */
  pastHeads: z.array(z.string()).default([]),
  cancelReason: z.string().nullable(),
  /** A canceled native item whose running turn Quirky couldn't prove stopped. */
  delegationStop: z.literal('unconfirmed').nullable().default(null)
})
export type BotAssignmentBody = z.infer<typeof assignmentBodySchema>

export type BotAssignmentRow = BotAssignmentBody & {
  state: BotAssignmentState
  revision: number
  attempt: number
  inputHash: string
  updatedAt: number
}

const resultSchema = z.object({
  resultId: z.string(),
  attempt: z.number().int().min(1),
  summary: z.string(),
  commitSha: z.string().nullable(),
  prUrl: z.string().nullable(),
  refs: z.array(botAssignmentEvidenceRefSchema),
  at: z.number()
})

const evidenceSchema = z.object({
  id: z.string(),
  assignmentId: z.string(),
  kind: z.enum(BOT_ASSIGNMENT_EVIDENCE_KINDS),
  verdict: z.enum(BOT_ASSIGNMENT_VERDICTS),
  commitSha: z.string().nullable(),
  fromAssignmentId: z.string().nullable(),
  refs: z.array(botAssignmentEvidenceRefSchema),
  state: z.enum(['valid', 'stale']),
  at: z.number()
})

export {
  BOT_ASSIGNMENT_WORKER_STATES,
  type BotAssignmentWorkerLink
} from './bot-assignment-worker-rows'

export type BotAssignmentWake = {
  occurrenceKey: string
  botId: string
  assignmentId: string
  trigger: BotTrigger
}

export function stableHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex')
}

function readAssignment(row: unknown): BotAssignmentRow | null {
  const body = assignmentBodySchema.safeParse(parseJson(field(row, 'assignment_json')))
  const state = BOT_ASSIGNMENT_STATES.find((value) => value === field(row, 'state'))
  if (!body.success || state === undefined) {
    return null
  }
  return {
    ...body.data,
    state,
    revision: Number(field(row, 'revision')),
    attempt: Number(field(row, 'attempt')),
    inputHash: String(field(row, 'input_hash')),
    updatedAt: Number(field(row, 'updated_ms'))
  }
}

/** The JSON column of a row: everything but the guarded columns the store keeps on their own. */
function bodyOf(row: BotAssignmentRow): BotAssignmentBody {
  return {
    assignmentId: row.assignmentId,
    botId: row.botId,
    itemId: row.itemId,
    title: row.title,
    kind: row.kind,
    executor: row.executor,
    owner: row.owner,
    workstreamId: row.workstreamId,
    parentAssignmentId: row.parentAssignmentId,
    rootAssignmentId: row.rootAssignmentId,
    depth: row.depth,
    acceptance: row.acceptance,
    permittedActions: row.permittedActions,
    deadlineAt: row.deadlineAt,
    budgetRef: row.budgetRef,
    reviewOf: row.reviewOf,
    createdAt: row.createdAt,
    headSha: row.headSha,
    pastHeads: row.pastHeads,
    cancelReason: row.cancelReason,
    delegationStop: row.delegationStop
  }
}

/**
 * The rows behind bot assignments in `bots.db`. Every method is one guarded statement or runs
 * inside the caller's write, so the service composes them into a single transaction.
 */
export class BotAssignmentStore extends BotAssignmentWorkerRows {
  write<T>(body: () => T): T {
    return this.database.write(() => body())
  }

  get(assignmentId: string): BotAssignmentRow | null {
    return readAssignment(
      this.database
        .connection()
        .prepare('SELECT * FROM bot_assignments WHERE id = ?')
        .get(assignmentId)
    )
  }

  byItem(itemId: string): BotAssignmentRow | null {
    return readAssignment(
      this.database
        .connection()
        .prepare('SELECT * FROM bot_assignments WHERE item_id = ?')
        .get(itemId)
    )
  }

  private many(sql: string, ...params: readonly Database.BindValue[]): BotAssignmentRow[] {
    return this.database
      .connection()
      .prepare(sql)
      .all(...params)
      .flatMap((row) => readAssignment(row) ?? [])
  }

  children(assignmentId: string): BotAssignmentRow[] {
    return this.many(
      'SELECT * FROM bot_assignments WHERE parent_id = ? ORDER BY created_ms, id',
      assignmentId
    )
  }

  tree(rootAssignmentId: string): BotAssignmentRow[] {
    return this.many(
      'SELECT * FROM bot_assignments WHERE root_id = ? ORDER BY depth, created_ms, id',
      rootAssignmentId
    )
  }

  /** Trees with an assignment carried by this bot, whole, so the parent and children show too. */
  forBot(botId: string, limit = 200): BotAssignmentRow[] {
    return this.many(
      `SELECT * FROM bot_assignments WHERE root_id IN
         (SELECT root_id FROM bot_assignments WHERE bot_id = ?)
       ORDER BY created_ms DESC, id LIMIT ?`,
      botId,
      limit
    )
  }

  forWorkstream(workstreamId: string, limit = 200): BotAssignmentRow[] {
    return this.many(
      `SELECT * FROM bot_assignments WHERE root_id IN
         (SELECT root_id FROM bot_assignments WHERE workstream_id = ?)
       ORDER BY created_ms DESC, id LIMIT ?`,
      workstreamId,
      limit
    )
  }

  /**
   * Assignments whose current attempt last reported this PR, however its reporter wrote the link.
   * A superseded result still links it: following a push retires the result, and the next push must
   * find the assignment too.
   */
  withPullRequest(prUrl: string): BotAssignmentRow[] {
    const key = prKeyFromRef(prUrl)
    if (key === null) {
      return []
    }
    const newestFirst = this.database
      .connection()
      .prepare(
        `SELECT a.*, json_extract(r.result_json, '$.prUrl') AS pr_url
         FROM bot_assignments AS a JOIN bot_assignment_results AS r
           ON r.assignment_id = a.id AND r.attempt = a.attempt
         WHERE json_extract(r.result_json, '$.prUrl') IS NOT NULL
         ORDER BY r.at_ms DESC, r.rowid DESC`
      )
      .all()
    const linked = new Set<string>()
    return newestFirst.flatMap((row) => {
      const id = String(field(row, 'id'))
      const reported = prKeyFromRef(String(field(row, 'pr_url')))
      // a link that isn't a PR leaves the one reported before it in place
      if (reported === null || linked.has(id)) {
        return []
      }
      linked.add(id)
      return reported === key ? (readAssignment(row) ?? []) : []
    })
  }

  openPastDeadline(now: number): BotAssignmentRow[] {
    return this.many(
      `SELECT * FROM bot_assignments WHERE state = 'open'
         AND json_extract(assignment_json, '$.deadlineAt') < ? ORDER BY depth`,
      now
    )
  }

  /** The soonest deadline of any open assignment, null when none has one. */
  nextOpenDeadline(): number | null {
    const [next] = this.many(
      `SELECT * FROM bot_assignments WHERE state = 'open'
         AND json_extract(assignment_json, '$.deadlineAt') IS NOT NULL
       ORDER BY json_extract(assignment_json, '$.deadlineAt') LIMIT 1`
    )
    return next?.deadlineAt ?? null
  }

  settledWithOpenItems(openStatuses: readonly string[]): BotAssignmentRow[] {
    return this.many(
      `SELECT a.* FROM bot_assignments AS a JOIN bot_items AS i ON i.id = a.item_id
       WHERE a.state <> 'open' AND i.status IN (SELECT value FROM json_each(?)) LIMIT 50`,
      JSON.stringify(openStatuses)
    )
  }

  /** Open assignments whose item was canceled under them, parents before children. */
  openWithCanceledItems(): BotAssignmentRow[] {
    return this.many(
      `SELECT a.* FROM bot_assignments AS a JOIN bot_items AS i ON i.id = a.item_id
       WHERE a.state = 'open' AND i.status = 'canceled' ORDER BY a.depth`
    )
  }

  insert(row: BotAssignmentRow, at: number): void {
    this.database
      .connection()
      .prepare(
        `INSERT INTO bot_assignments (id, bot_id, item_id, parent_id, root_id, depth, workstream_id,
           state, revision, attempt, input_hash, assignment_json, created_ms, updated_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.assignmentId,
        row.botId,
        row.itemId,
        row.parentAssignmentId,
        row.rootAssignmentId,
        row.depth,
        row.workstreamId,
        row.state,
        row.revision,
        row.attempt,
        row.inputHash,
        JSON.stringify(bodyOf(row)),
        at,
        at
      )
  }

  /** Moves an assignment on only from the revision the caller read; false when it changed since. */
  update(
    row: BotAssignmentRow,
    patch: Partial<
      Pick<
        BotAssignmentRow,
        'state' | 'attempt' | 'headSha' | 'pastHeads' | 'cancelReason' | 'delegationStop'
      >
    >,
    at: number
  ): boolean {
    const next: BotAssignmentRow = { ...row, ...patch }
    const changed = this.database
      .connection()
      .prepare(
        `UPDATE bot_assignments SET state = ?, attempt = ?, revision = revision + 1,
           assignment_json = ?, updated_ms = ? WHERE id = ? AND revision = ?`
      )
      .run(
        next.state,
        next.attempt,
        JSON.stringify(bodyOf(next)),
        at,
        row.assignmentId,
        row.revision
      )
    return changed.changes === 1
  }

  results(assignmentId: string): { result: BotAssignmentResult; state: string; hash: string }[] {
    return this.database
      .connection()
      .prepare('SELECT * FROM bot_assignment_results WHERE assignment_id = ? ORDER BY at_ms')
      .all(assignmentId)
      .flatMap((row) => {
        const parsed = resultSchema.safeParse(parseJson(field(row, 'result_json')))
        return parsed.success
          ? [
              {
                result: parsed.data,
                state: String(field(row, 'state')),
                hash: String(field(row, 'input_hash'))
              }
            ]
          : []
      })
  }

  acceptedResult(assignmentId: string): BotAssignmentResult | null {
    return this.results(assignmentId).find(({ state }) => state === 'accepted')?.result ?? null
  }

  insertResult(assignmentId: string, result: BotAssignmentResult, hash: string): void {
    this.database
      .connection()
      .prepare(
        `INSERT INTO bot_assignment_results (assignment_id, result_id, attempt, input_hash, state,
           result_json, at_ms) VALUES (?, ?, ?, ?, 'accepted', ?, ?)`
      )
      .run(assignmentId, result.resultId, result.attempt, hash, JSON.stringify(result), result.at)
  }

  /** Retires the accepted result, except one already on `keepCommit`. */
  supersedeResults(assignmentId: string, keepCommit?: string): void {
    for (const { result, state } of this.results(assignmentId)) {
      if (state === 'accepted' && (keepCommit === undefined || result.commitSha !== keepCommit)) {
        this.database
          .connection()
          .prepare(
            `UPDATE bot_assignment_results SET state = 'superseded'
             WHERE assignment_id = ? AND result_id = ?`
          )
          .run(assignmentId, result.resultId)
      }
    }
  }

  evidence(assignmentId: string): BotAssignmentEvidence[] {
    return this.database
      .connection()
      .prepare('SELECT evidence_json, state FROM bot_assignment_evidence WHERE assignment_id = ?')
      .all(assignmentId)
      .flatMap((row): BotAssignmentEvidence[] => {
        const parsed = evidenceSchema.safeParse(parseJson(field(row, 'evidence_json')))
        const state = field(row, 'state') === 'stale' ? 'stale' : 'valid'
        return parsed.success ? [{ ...parsed.data, state }] : []
      })
      .sort((a, b) => a.at - b.at)
  }

  insertEvidence(evidence: BotAssignmentEvidence): void {
    this.database
      .connection()
      .prepare(
        `INSERT INTO bot_assignment_evidence (id, assignment_id, kind, commit_sha, verdict, state,
           evidence_json, at_ms) VALUES (?, ?, ?, ?, ?, 'valid', ?, ?)`
      )
      .run(
        evidence.id,
        evidence.assignmentId,
        evidence.kind,
        evidence.commitSha,
        evidence.verdict,
        JSON.stringify(evidence),
        evidence.at
      )
  }

  /** Its judge's newer verdict counts instead; the older one stays on the record as stale. */
  replaceEvidence(id: string): void {
    this.database
      .connection()
      .prepare(`UPDATE bot_assignment_evidence SET state = 'stale' WHERE id = ?`)
      .run(id)
  }

  /** Evidence judged at any commit but `headSha` stops counting. */
  staleEvidence(assignmentId: string, headSha: string): number {
    const changed = this.database
      .connection()
      .prepare(
        `UPDATE bot_assignment_evidence SET state = 'stale'
         WHERE assignment_id = ? AND state = 'valid' AND (commit_sha IS NULL OR commit_sha <> ?)`
      )
      .run(assignmentId, headSha)
    return Number(changed.changes)
  }

  owe(wake: BotAssignmentWake, at: number): void {
    this.database
      .connection()
      .prepare(
        `INSERT OR IGNORE INTO bot_assignment_wakes (occurrence_key, bot_id, assignment_id,
           trigger_json, state, created_ms) VALUES (?, ?, ?, ?, 'pending', ?)`
      )
      .run(wake.occurrenceKey, wake.botId, wake.assignmentId, JSON.stringify(wake.trigger), at)
  }

  pendingWakes(limit: number): BotAssignmentWake[] {
    return this.database
      .connection()
      .prepare(
        `SELECT * FROM bot_assignment_wakes WHERE state = 'pending' ORDER BY created_ms LIMIT ?`
      )
      .all(limit)
      .flatMap((row) => {
        const trigger = botTriggerSchema.safeParse(parseJson(field(row, 'trigger_json')))
        return trigger.success
          ? [
              {
                occurrenceKey: String(field(row, 'occurrence_key')),
                botId: String(field(row, 'bot_id')),
                assignmentId: String(field(row, 'assignment_id')),
                trigger: trigger.data
              }
            ]
          : []
      })
  }

  hasPendingWake(assignmentId: string): boolean {
    return (
      this.database
        .connection()
        .prepare(
          `SELECT 1 FROM bot_assignment_wakes WHERE assignment_id = ? AND state = 'pending' LIMIT 1`
        )
        .get(assignmentId) !== undefined
    )
  }

  settleWake(
    wake: Pick<BotAssignmentWake, 'botId' | 'occurrenceKey'>,
    state: 'sent' | 'dropped'
  ): boolean {
    const changed = this.database
      .connection()
      .prepare(
        `UPDATE bot_assignment_wakes SET state = ? WHERE bot_id = ? AND occurrence_key = ?
           AND state = 'pending'`
      )
      .run(state, wake.botId, wake.occurrenceKey)
    return Number(changed.changes) > 0
  }

  dropWakes(assignmentIds: readonly string[]): void {
    this.database
      .connection()
      .prepare(
        `UPDATE bot_assignment_wakes SET state = 'dropped' WHERE state = 'pending'
           AND assignment_id IN (SELECT value FROM json_each(?))`
      )
      .run(JSON.stringify(assignmentIds))
  }
}
