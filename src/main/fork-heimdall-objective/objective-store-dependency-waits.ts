import { z } from 'zod'
import {
  dependencyRequestProblem,
  type DependencyGraphTask
} from '../../shared/fork-heimdall-objective/dependency-wait-graph'
import {
  dependencyWaitIsOpen,
  OBJECTIVE_DEPENDENCY_REQUESTS_MAX,
  ObjectiveDependencyProblemSchema,
  ObjectiveDependencyRequestSchema,
  ObjectiveDependencyWaitSchema,
  type ObjectiveDependencyProblem,
  type ObjectiveDependencyWait
} from '../../shared/fork-heimdall-objective/dependency-wait-types'
import { ImplementerReportSchema } from '../../shared/fork-heimdall-objective/plan-schema'
import type Database from '../sqlite/sync-database'
import type { ObjectiveDatabase } from './objective-database'
import { runObjectiveMutation } from './objective-database-transaction'
import { DependenciesSchema, parseJson } from './objective-store-data'
import { allRows, oneRow } from './objective-store-queries'

const PayloadSchema = z
  .object({
    rootEvidenceKey: z.string().min(1),
    planTaskDigest: z.string().min(1),
    /** Both null when the edits stay in the enrolled workspace. */
    baseCommit: z.string().nullable(),
    parkedCommit: z.string().nullable(),
    attemptFingerprint: z.string().min(1),
    request: ObjectiveDependencyRequestSchema,
    report: ImplementerReportSchema,
    reportDigest: z.string().min(1)
  })
  .strict()
export type DependencyWaitPayload = z.infer<typeof PayloadSchema>

const AcceptedProblemsSchema = z.array(
  z
    .object({
      problem: ObjectiveDependencyProblemSchema,
      approvalEventId: z.string().min(1),
      atMs: z.number()
    })
    .strict()
)

export type StoredDependencyWait = ObjectiveDependencyWait &
  DependencyWaitPayload & {
    watcherId: string
    acceptedProblems: ObjectiveDependencyProblem[]
  }

type WaitRow = {
  operation_id: string
  watcher_id: string
  revision_id: string
  task_key: string
  ordinal: number
  provider_task_key: string
  dispatch_id: string
  state: string
  reason: string | null
  payload_json: string
  worker_stopped_at_ms: number | null
  accepted_json: string
  created_at_ms: number
}

const COLUMNS = `operation_id, watcher_id, revision_id, task_key, ordinal, provider_task_key,
  dispatch_id, state, reason, payload_json, worker_stopped_at_ms, accepted_json, created_at_ms`
const OPEN_STATES = `('waiting', 'blocked', 'woken')`

function projected(row: WaitRow, payload: DependencyWaitPayload): ObjectiveDependencyWait {
  return ObjectiveDependencyWaitSchema.parse({
    operationId: row.operation_id,
    revisionId: row.revision_id,
    taskKey: row.task_key,
    ordinal: row.ordinal,
    providerTaskKey: row.provider_task_key,
    requiredPaths: payload.request.requires.paths,
    requestReason: payload.request.reason,
    dispatchId: row.dispatch_id,
    rootEvidenceKey: payload.rootEvidenceKey,
    state: row.state,
    reason: row.reason,
    isolated: payload.parkedCommit !== null,
    workerStoppedAtMs: row.worker_stopped_at_ms,
    createdAtMs: row.created_at_ms
  })
}

function stored(row: WaitRow): StoredDependencyWait {
  const payload = parseJson(PayloadSchema, row.payload_json, 'dependency wait')
  return {
    ...projected(row, payload),
    ...payload,
    watcherId: row.watcher_id,
    acceptedProblems: parseJson(
      AcceptedProblemsSchema,
      row.accepted_json,
      'accepted dependency problems'
    ).map(({ problem }) => problem)
  }
}

export type ParkDependencyWaitArgs = {
  watcherId: string
  revisionId: string
  taskKey: string
  dispatchId: string
  payload: DependencyWaitPayload
  createdAtMs: number
}

/**
 * Suspended tasks and the one wake each may have. Registered before the provider is looked at, and
 * a finished provider stays readable in the plan, so an early result is never missed. One
 * conditional update claims a wake, so a restart or a second host cannot repeat it.
 */
export class ObjectiveStoreDependencyWaits {
  constructor(private readonly database: ObjectiveDatabase) {}

  /** Oldest first, so of two requests that would block each other the later one gives way. */
  open(watcherId: string): StoredDependencyWait[] {
    return this.select(`watcher_id = ? AND state IN ${OPEN_STATES}`, watcherId)
  }

  forDispatch(watcherId: string, dispatchId: string): StoredDependencyWait | null {
    return this.select('watcher_id = ? AND dispatch_id = ?', watcherId, dispatchId)[0] ?? null
  }

  latest(revisionId: string, taskKey: string): StoredDependencyWait | null {
    return this.select('revision_id = ? AND task_key = ?', revisionId, taskKey).at(-1) ?? null
  }

  /** Dispatches whose saved edits no later dispatch took over. */
  suspendedDispatchIds(watcherId: string): ReadonlySet<string> {
    return new Set(
      this.rows(`watcher_id = ? AND state <> 'resumed'`, watcherId).map(
        ({ dispatch_id }) => dispatch_id
      )
    )
  }

  /** True while the saved edits of an unfinished task still have to go onto a clean enrolled branch. */
  needsCleanBranch(watcherId: string): boolean {
    return this.select(
      `watcher_id = ? AND (state IN ${OPEN_STATES} OR (state = 'resumed' AND EXISTS (
         SELECT 1 FROM plan_node n JOIN plan_revision r ON r.id = n.revision_id
         WHERE n.revision_id = dependency_wait.revision_id AND n.task_key = dependency_wait.task_key
           AND n.dispatch_id IS NULL AND r.status = 'approved')))`,
      watcherId
    ).some(({ isolated }) => isolated)
  }

  /** Each task's latest wait while it still decides what the task does next. */
  project(watcherId: string): ObjectiveDependencyWait[] {
    const planned = this.database
      .connection()
      .prepare('SELECT 1 FROM plan_node WHERE revision_id = ? AND task_key = ?')
    const latest = new Map<string, WaitRow>()
    for (const row of this.rows('watcher_id = ?', watcherId)) {
      latest.set(`${row.revision_id}\0${row.task_key}`, row)
    }
    return [...latest.values()]
      .map((row) => projected(row, parseJson(PayloadSchema, row.payload_json, 'dependency wait')))
      .filter(
        (wait) =>
          dependencyWaitIsOpen(wait) ||
          ((wait.reason === 'task-amended' || wait.reason === 'task-removed') &&
            planned.get(wait.revisionId, wait.taskKey) !== undefined)
      )
  }

  requestProblem(
    args: Pick<StoredDependencyWait, 'watcherId' | 'revisionId' | 'taskKey' | 'providerTaskKey'>
  ): ObjectiveDependencyProblem | null {
    return dependencyWaitProblem(
      planTasks(this.database.connection(), args.revisionId),
      this.open(args.watcherId),
      { ...args, ordinal: (this.latest(args.revisionId, args.taskKey)?.ordinal ?? 0) + 1 }
    )
  }

  /**
   * Stops the dispatch and registers its wait together, or does neither. Null means the dispatch,
   * task or plan is no longer the current one, so nothing may be suspended for it.
   */
  park(args: ParkDependencyWaitArgs): StoredDependencyWait | null {
    const payload = PayloadSchema.parse(args.payload)
    return runObjectiveMutation(this.database, (db) => {
      const tasks = planTasks(db, args.revisionId)
      const task = tasks.find(({ taskKey }) => taskKey === args.taskKey)
      if (!task || task.finished || !stopDispatch(db, args, payload)) {
        return null
      }
      const ordinal = (this.latest(args.revisionId, args.taskKey)?.ordinal ?? 0) + 1
      const operationId = `${args.revisionId}:${args.taskKey}:w${ordinal}`
      const problem = this.requestProblem({ ...args, providerTaskKey: payload.request.provider })
      db.prepare(
        `INSERT INTO dependency_wait (operation_id, watcher_id, revision_id, task_key, ordinal,
           provider_task_key, dispatch_id, state, reason, payload_json, created_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        operationId,
        args.watcherId,
        args.revisionId,
        args.taskKey,
        ordinal,
        payload.request.provider,
        args.dispatchId,
        problem === null ? 'waiting' : 'blocked',
        problem,
        JSON.stringify(payload),
        args.createdAtMs
      )
      return this.forDispatch(args.watcherId, args.dispatchId)
    })
  }

  markWorkerStopped(operationId: string, atMs: number): void {
    runObjectiveMutation(this.database, (db) => {
      db.prepare(
        `UPDATE dependency_wait SET worker_stopped_at_ms = ?
         WHERE operation_id = ? AND worker_stopped_at_ms IS NULL`
      ).run(atMs, operationId)
    })
  }

  settle(
    operationId: string,
    { state, reason }: Pick<ObjectiveDependencyWait, 'state' | 'reason'>,
    atMs: number
  ): void {
    runObjectiveMutation(this.database, (db) => {
      db.prepare(
        `UPDATE dependency_wait SET state = ?, reason = ?, settled_at_ms = ?
         WHERE operation_id = ? AND state IN ${OPEN_STATES}`
      ).run(state, reason, state === 'cancelled' ? atMs : null, operationId)
    })
  }

  /** Accepts one exact problem. A different one later asks again. */
  accept(
    operationId: string,
    problem: ObjectiveDependencyProblem,
    approval: { eventId: string; atMs: number }
  ): boolean {
    return runObjectiveMutation(this.database, (db) => {
      const { changes } = db
        .prepare(
          `UPDATE dependency_wait SET accepted_json = json_insert(accepted_json, '$[#]', json(?))
           WHERE operation_id = ? AND state = 'blocked' AND reason = ?`
        )
        .run(
          JSON.stringify({ problem, approvalEventId: approval.eventId, atMs: approval.atMs }),
          operationId,
          problem
        )
      return changes === 1
    })
  }

  /** The only way a suspended task gets a worker back. False means this attempt may not have it. */
  claim(operationId: string, attemptFingerprint: string, atMs: number): boolean {
    return runObjectiveMutation(this.database, (db) => {
      db.prepare(
        `UPDATE dependency_wait SET state = 'resumed', resume_fingerprint = ?, settled_at_ms = ?
         WHERE operation_id = ? AND state = 'woken' AND worker_stopped_at_ms IS NOT NULL
           AND EXISTS (SELECT 1 FROM plan_revision r
             WHERE r.id = dependency_wait.revision_id AND r.status = 'approved')
           AND (reason IS NOT NULL OR EXISTS (SELECT 1 FROM plan_node n
             WHERE n.revision_id = dependency_wait.revision_id
               AND n.task_key = dependency_wait.provider_task_key AND n.dispatch_id IS NOT NULL))`
      ).run(attemptFingerprint, atMs, operationId)
      return (
        oneRow<{ found: number }>(
          db.prepare(
            `SELECT 1 AS found FROM dependency_wait
             WHERE operation_id = ? AND state = 'resumed' AND resume_fingerprint = ?`
          ),
          operationId,
          attemptFingerprint
        ) !== undefined
      )
    })
  }

  private select(where: string, ...values: string[]): StoredDependencyWait[] {
    return this.rows(where, ...values).map(stored)
  }

  private rows(where: string, ...values: string[]): WaitRow[] {
    return allRows<WaitRow>(
      this.database.connection().prepare(
        `SELECT ${COLUMNS} FROM dependency_wait WHERE ${where}
           ORDER BY created_at_ms, rowid`
      ),
      ...values
    )
  }
}

function planTasks(db: Database.Database, revisionId: string): DependencyGraphTask[] {
  return allRows<{ task_key: string; deps_json: string; dispatch_id: string | null }>(
    db.prepare(
      `SELECT n.task_key, n.deps_json, n.dispatch_id FROM plan_node n
       JOIN plan_revision r ON r.id = n.revision_id
       WHERE n.revision_id = ? AND r.status = 'approved' ORDER BY n.ordinal, n.task_key`
    ),
    revisionId
  ).map((row) => ({
    taskKey: row.task_key,
    deps: parseJson(DependenciesSchema, row.deps_json, 'node dependencies'),
    finished: row.dispatch_id !== null
  }))
}

/** An in-place dispatch has no record, so only an isolated one is stopped here. */
function stopDispatch(
  db: Database.Database,
  args: ParkDependencyWaitArgs,
  payload: DependencyWaitPayload
): boolean {
  return (
    payload.parkedCommit === null ||
    db
      .prepare(
        `UPDATE objective_dispatch SET state = 'discarded', setup_state = 'retained', commit_sha = ?
         WHERE attempt_fingerprint = ? AND watcher_id = ? AND dispatch_id = ?
           AND plan_task_digest = ? AND state IN ('running', 'resolving-conflict')`
      )
      .run(
        payload.parkedCommit,
        payload.attemptFingerprint,
        args.watcherId,
        args.dispatchId,
        payload.planTaskDigest
      ).changes === 1
  )
}

/** Judges one request against the waits registered before it that are not themselves refused. */
export function dependencyWaitProblem(
  tasks: readonly DependencyGraphTask[],
  earlier: readonly Pick<
    ObjectiveDependencyWait,
    'taskKey' | 'providerTaskKey' | 'state' | 'reason'
  >[],
  request: Pick<ObjectiveDependencyWait, 'taskKey' | 'providerTaskKey' | 'ordinal'>
): ObjectiveDependencyProblem | null {
  return (
    dependencyRequestProblem(
      tasks,
      earlier.filter(
        ({ state, reason }) =>
          (state === 'waiting' && reason === null) || reason === 'worker-not-stopped'
      ),
      request
    ) ?? (request.ordinal > OBJECTIVE_DEPENDENCY_REQUESTS_MAX ? 'request-limit' : null)
  )
}
