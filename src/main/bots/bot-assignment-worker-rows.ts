import type { BotDatabase } from './bot-database'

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
  /** The secret a paired host bound the launch to; null for a local launch or an unbound one. */
  launchProof: string | null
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

export function field(row: unknown, name: string): unknown {
  return typeof row === 'object' && row !== null ? Reflect.get(row, name) : undefined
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
    launchProof: text('launch_proof'),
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

/** The worker links behind assignment attempts in `bots.db`, each change one guarded statement. */
export class BotAssignmentWorkerRows {
  constructor(protected readonly database: BotDatabase) {}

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
           kind, session_id, worktree_id, launch_handle, launcher_session_id, launch_proof, pty_id,
           agent, state, reason, stop_attempts, linked_ms, updated_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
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
        link.launchProof,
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
}
