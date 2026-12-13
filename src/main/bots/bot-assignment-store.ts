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
import type { BotDatabase } from './bot-database'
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
  cancelReason: z.string().nullable()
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

export const BOT_ASSIGNMENT_WORKER_STATES = [
  'live',
  'disconnected',
  'unverifiable',
  'stopping',
  'stopped',
  'stop-failed'
] as const

/**
 * A worker one attempt launched, by the exact identity its launch returned: the structured
 * session id, or the terminal's launch handle and, once proven through it, its PTY id.
 */
export type BotAssignmentWorkerLink = {
  assignmentId: string
  attempt: number
  hostId: string
  paneKey: string
  kind: 'structured' | 'terminal'
  sessionId: string | null
  worktreeId: string
  launchHandle: string | null
  /** The bot session that launched it: the caller the host will let claim it. */
  launcherSessionId: string | null
  /** The host's opaque claim, the only thing that authorizes reading or stopping this worker. */
  claimToken: string | null
  ptyId: string | null
  agent: string
  /** `disconnected` proved exited; `unverifiable` couldn't be told apart from live. */
  state: (typeof BOT_ASSIGNMENT_WORKER_STATES)[number]
  reason: string | null
  stopAttempts: number
  linkedAt: number
}

export type BotAssignmentWake = {
  occurrenceKey: string
  botId: string
  assignmentId: string
  trigger: BotTrigger
}

export function stableHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex')
}

function field(row: unknown, name: string): unknown {
  return typeof row === 'object' && row !== null ? Reflect.get(row, name) : undefined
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

function readWorker(row: unknown): BotAssignmentWorkerLink {
  const text = (name: string): string | null => {
    const value = field(row, name)
    return typeof value === 'string' ? value : null
  }
  const session = text('session_id')
  return {
    assignmentId: String(field(row, 'assignment_id')),
    attempt: Number(field(row, 'attempt')),
    hostId: String(field(row, 'host_id')),
    paneKey: String(field(row, 'pane_key')),
    kind: session === null ? 'terminal' : 'structured',
    sessionId: session,
    worktreeId: String(field(row, 'worktree_id')),
    launchHandle: text('launch_handle'),
    launcherSessionId: text('launcher_session_id'),
    claimToken: text('claim_token'),
    ptyId: text('pty_id'),
    agent: String(field(row, 'agent')),
    state:
      BOT_ASSIGNMENT_WORKER_STATES.find((value) => value === field(row, 'state')) ?? 'stop-failed',
    reason: text('reason'),
    stopAttempts: Number(field(row, 'stop_attempts')),
    linkedAt: Number(field(row, 'linked_ms'))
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
    cancelReason: row.cancelReason
  }
}

/**
 * The rows behind bot assignments in `bots.db`. Every method is one guarded statement or runs
 * inside the caller's write, so the service composes them into a single transaction.
 */
export class BotAssignmentStore {
  constructor(private readonly database: BotDatabase) {}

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

  private many(sql: string, ...params: unknown[]): BotAssignmentRow[] {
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

  /** Assignments whose accepted result delivered this PR. */
  withPullRequest(prUrl: string): BotAssignmentRow[] {
    return this.many(
      `SELECT a.* FROM bot_assignments AS a JOIN bot_assignment_results AS r
         ON r.assignment_id = a.id AND r.state = 'accepted'
       WHERE json_extract(r.result_json, '$.prUrl') = ?`,
      prUrl
    )
  }

  openPastDeadline(now: number): BotAssignmentRow[] {
    return this.many(
      `SELECT * FROM bot_assignments WHERE state = 'open'
         AND json_extract(assignment_json, '$.deadlineAt') < ? ORDER BY depth`,
      now
    )
  }

  settledWithOpenItems(openStatuses: readonly string[]): BotAssignmentRow[] {
    return this.many(
      `SELECT a.* FROM bot_assignments AS a JOIN bot_items AS i ON i.id = a.item_id
       WHERE a.state <> 'open' AND i.status IN (SELECT value FROM json_each(?)) LIMIT 50`,
      JSON.stringify(openStatuses)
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
    patch: Partial<Pick<BotAssignmentRow, 'state' | 'attempt' | 'headSha' | 'cancelReason'>>,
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
      .flatMap((row) => {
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

  /** Evidence judged at any commit but `headSha` stops counting. */
  staleEvidence(assignmentId: string, headSha: string): number {
    return this.database
      .connection()
      .prepare(
        `UPDATE bot_assignment_evidence SET state = 'stale'
         WHERE assignment_id = ? AND state = 'valid' AND (commit_sha IS NULL OR commit_sha <> ?)`
      )
      .run(assignmentId, headSha).changes
  }

  workers(assignmentId: string): BotAssignmentWorkerLink[] {
    return this.database
      .connection()
      .prepare('SELECT * FROM bot_assignment_workers WHERE assignment_id = ? ORDER BY attempt')
      .all(assignmentId)
      .map(readWorker)
  }

  linkWorker(link: BotAssignmentWorkerLink, at: number): void {
    this.database
      .connection()
      .prepare(
        `INSERT OR IGNORE INTO bot_assignment_workers (assignment_id, attempt, host_id, pane_key,
           kind, session_id, worktree_id, launch_handle, launcher_session_id, pty_id, agent, state,
           reason, stop_attempts, linked_ms, updated_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .run(
        link.assignmentId,
        link.attempt,
        link.hostId,
        link.paneKey,
        link.kind,
        link.sessionId,
        link.worktreeId,
        link.launchHandle,
        link.launcherSessionId,
        link.ptyId,
        link.agent,
        link.state,
        link.reason,
        at,
        at
      )
  }

  /** Records what a probe or stop learned about one link, only while it is still in `from`. */
  settleWorker(
    link: BotAssignmentWorkerLink,
    from: readonly BotAssignmentWorkerLink['state'][],
    patch: { state: BotAssignmentWorkerLink['state']; reason?: string | null; ptyId?: string },
    at: number
  ): boolean {
    return (
      this.database
        .connection()
        .prepare(
          `UPDATE bot_assignment_workers SET state = ?, reason = ?, pty_id = COALESCE(pty_id, ?),
             updated_ms = ?
           WHERE assignment_id = ? AND attempt = ? AND host_id = ? AND pane_key = ?
             AND state IN (SELECT value FROM json_each(?))`
        )
        .run(
          patch.state,
          patch.reason ?? null,
          patch.ptyId ?? null,
          at,
          link.assignmentId,
          link.attempt,
          link.hostId,
          link.paneKey,
          JSON.stringify(from)
        ).changes === 1
    )
  }

  /** Keeps the host's claim for a link, and the PTY it proved; set once, never replaced. */
  saveClaim(link: BotAssignmentWorkerLink, token: string, ptyId: string | null, at: number): void {
    this.database
      .connection()
      .prepare(
        `UPDATE bot_assignment_workers SET claim_token = ?, pty_id = COALESCE(pty_id, ?),
           updated_ms = ?
         WHERE assignment_id = ? AND attempt = ? AND host_id = ? AND pane_key = ?
           AND claim_token IS NULL`
      )
      .run(token, ptyId, at, link.assignmentId, link.attempt, link.hostId, link.paneKey)
  }

  /** Links in these states across every assignment, oldest change first. */
  workersInStates(
    states: readonly BotAssignmentWorkerLink['state'][],
    limit: number
  ): BotAssignmentWorkerLink[] {
    return this.database
      .connection()
      .prepare(
        `SELECT * FROM bot_assignment_workers WHERE state IN (SELECT value FROM json_each(?))
         ORDER BY updated_ms LIMIT ?`
      )
      .all(JSON.stringify(states), limit)
      .map(readWorker)
  }

  /** Moves workers of an assignment from one state to another, optionally only older attempts. */
  moveWorkers(
    assignmentId: string,
    from: readonly BotAssignmentWorkerLink['state'][],
    to: BotAssignmentWorkerLink['state'],
    at: number,
    beforeAttempt?: number
  ): void {
    this.database
      .connection()
      .prepare(
        `UPDATE bot_assignment_workers SET state = ?, updated_ms = ?
         WHERE assignment_id = ? AND state IN (SELECT value FROM json_each(?)) AND attempt < ?`
      )
      .run(to, at, assignmentId, JSON.stringify(from), beforeAttempt ?? Number.MAX_SAFE_INTEGER)
  }

  /** One stop attempt's outcome; a refusal stops retrying at once, a failure after `maxAttempts`. */
  settleWorkerStop(
    link: BotAssignmentWorkerLink,
    outcome: 'stopped' | 'refused' | 'failed',
    reason: string | null,
    maxAttempts: number,
    at: number
  ): void {
    this.database
      .connection()
      .prepare(
        `UPDATE bot_assignment_workers SET
           state = CASE ? WHEN 'stopped' THEN 'stopped' WHEN 'refused' THEN 'stop-failed'
             ELSE CASE WHEN stop_attempts + 1 >= ? THEN 'stop-failed' ELSE 'stopping' END END,
           reason = ?, stop_attempts = stop_attempts + 1, updated_ms = ?
         WHERE assignment_id = ? AND attempt = ? AND host_id = ? AND pane_key = ?
           AND state = 'stopping'`
      )
      .run(
        outcome,
        maxAttempts,
        reason,
        at,
        link.assignmentId,
        link.attempt,
        link.hostId,
        link.paneKey
      )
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
  ): void {
    this.database
      .connection()
      .prepare(
        `UPDATE bot_assignment_wakes SET state = ? WHERE bot_id = ? AND occurrence_key = ?
           AND state = 'pending'`
      )
      .run(state, wake.botId, wake.occurrenceKey)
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
