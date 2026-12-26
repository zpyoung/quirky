import { z } from 'zod'
import {
  LOOP_ATTEMPTS_SENT,
  LOOP_CHECKPOINTS_SENT,
  LOOP_DECISIONS_SENT,
  LOOP_OWNER_DECISIONS_SENT,
  LOOP_RACES_SENT,
  LOOP_RESTORES_SENT,
  record,
  type LoopHistoryListQuery,
  type LoopHistoryPage,
  type LoopHistoryReadQuery,
  type LoopRecord
} from '../../shared/plugins/loop-history'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import {
  IterationEndReasonSchema,
  LOOP_RECENT_ITERATIONS_LIMIT
} from '../../shared/fork-loops/loop-types'
import { pageAfter } from '../plugins/plugin-cursor-page'
import { operationDigest } from '../plugins/plugin-workflow-store'
import type Database from '../sqlite/sync-database'
import { LoopAttemptStore } from './loop-attempt-store'
import type { LoopBudgetStore } from './loop-budget-store'
import { LOOP_READ_COLUMNS, toStoredLoop } from './loop-database'
import type { LoopRecordsDatabase } from './loop-database-write'
import { loopRecordOf, type LoopFacts } from './loop-history-record'
import { readDecisions } from './loop-objective-records'
import { raceScope } from './loop-race-records'

/** Raise it when the same facts give another record, so that every loop is read again. */
const RECORD_VERSION = 2

const count = z.number()
const LoopIdentitySchema = z.object({ id: z.string(), worktree_id: z.string() })

/** Every column a record uses. `updated_at` moves without them, and stays still when some change. */
const LOOP_FACTS = `SELECT workspace_kind, agent, launch_overrides_json, preset, config_revision,
  objective_revision, state, pause_reason, adaptive_pause_reason, checkpoint_pause_reason,
  handoff_pause_reason, iterations_completed, active_ms, cost_usd, external_wait_ms, created_at, ended_at
  FROM loops WHERE id = ?1`

const LEDGER_FACTS = `SELECT json_extract(allowance_json, '$.revision') AS revision
  FROM loop_budget_allowances WHERE loop_id = ?1`

const ATTEMPT_FACTS = `SELECT COUNT(*) AS count, COUNT(DISTINCT n) AS iterations,
  COALESCE(SUM(disposition = 'interrupted'), 0) AS interrupted,
  (SELECT attempt_json FROM loop_attempts WHERE loop_id = ?1 ORDER BY n DESC, attempt DESC LIMIT 1)
    AS newest
  FROM loop_attempts WHERE loop_id = ?1`

const ITERATION_FACTS = `SELECT
  COALESCE(SUM(prompt_sent <> '' AND cost_usd IS NULL), 0) AS unpriced,
  COALESCE(SUM(evaluator_json IS NOT NULL), 0) AS evaluated,
  COALESCE(SUM(end_reason = 'interrupted'), 0) AS interrupted,
  COALESCE(SUM(n = 1 AND attempt = 0), 0) AS first
  FROM iterations WHERE loop_id = ?1`

/** A race compares its own files, so they are no results of the loop. */
const OF_NO_RACE = `scope NOT LIKE '${raceScope('')}%'`

/** The result of a race goes into the workspace as a restore does, but nothing goes back by it. */
const RACE_RESULTS = `SELECT w.candidate_seq FROM loop_race_workers w
  JOIN loop_races o ON o.id = w.race_id WHERE o.loop_id = ?1 AND w.candidate_seq IS NOT NULL`

/** The iterations a loop's snapshot shows, newest first. */
const RECENT_FACTS = `SELECT end_reason AS endReason,
  CASE WHEN json_valid(diff_json) THEN json_extract(diff_json, '$.added') END AS added
  FROM iterations WHERE loop_id = ?1
  ORDER BY n DESC, attempt DESC LIMIT ${LOOP_RECENT_ITERATIONS_LIMIT}`

const QUEUE_FACTS = `SELECT DISTINCT state FROM queue_items WHERE loop_id = ?1 ORDER BY state`

const CHECKPOINT_FACTS = `SELECT seq, at, objective_revision AS objectiveRevision,
  json_extract(iteration_json, '$.n') AS n, json_extract(iteration_json, '$.attempt') AS attempt,
  standing, eligible, withdrawn_reason IS NOT NULL AS withdrawn
  FROM checkpoints WHERE loop_id = ?1 AND ${OF_NO_RACE}
  ORDER BY seq DESC LIMIT ${LOOP_CHECKPOINTS_SENT}`

const RESTORE_FACTS = `SELECT seq, at, checkpoint_seq AS checkpoint, source, state
  FROM restores WHERE loop_id = ?1 AND checkpoint_seq NOT IN (${RACE_RESULTS})
  ORDER BY seq DESC LIMIT ${LOOP_RESTORES_SENT}`

const RACE_FACTS = `SELECT r.id, r.created_at AS at, r.source AS trigger, r.purpose, r.state,
  (SELECT COUNT(*) FROM loop_race_workers w WHERE w.race_id = r.id AND w.ran_json IS NOT NULL)
    AS workers,
  (SELECT source FROM restores a WHERE r.state = 'applied' AND a.loop_id = r.loop_id
     AND a.checkpoint_seq = r.selected AND a.seq > r.restores_before AND a.state = 'applied'
   ORDER BY a.seq LIMIT 1) AS appliedBy
  FROM loop_races r WHERE r.loop_id = ?1 ORDER BY r.rowid DESC LIMIT ${LOOP_RACES_SENT}`

/** Every agent and model that was at work: the loop's own, those of a race and those they started. */
const WORKER_FACTS = `SELECT DISTINCT json_extract(binding, '$.agent') AS agent,
  json_extract(binding, '$.model') AS model FROM (
    SELECT binding_json AS binding FROM loop_agent_sessions
      WHERE loop_id = ?1 AND state NOT IN ('starting', 'failed')
    UNION ALL
    SELECT w.ran_json FROM loop_race_workers w JOIN loop_races r ON r.id = w.race_id
      WHERE r.loop_id = ?1 AND w.ran_json IS NOT NULL
    UNION ALL
    SELECT json_object('agent', agent, 'model', model) FROM loop_nested_sessions
      WHERE loop_id = ?1 AND (address_json IS NOT NULL OR last_seen <> 'starting')
  ) ORDER BY agent, model`

/**
 * Which session each attempt of a loop with an agent plan ran in; 1 is the one the plan found. Two
 * more than are sent: the one before the oldest, and one that still runs.
 */
const SESSION_FACTS = `SELECT n, attempt, COALESCE(agent_session, 1) AS session FROM iterations
  WHERE loop_id = ?1 AND EXISTS (SELECT 1 FROM loop_agent_sessions WHERE loop_id = ?1)
  ORDER BY n DESC, attempt DESC LIMIT ${LOOP_ATTEMPTS_SENT + 2}`

/**
 * An answer's own time is overwritten when the change it approved ends, so that uses the start. A
 * restore that began after that end belongs to a later question. Nothing runs between a yes to a
 * fresh session and its end.
 */
const QUESTION_FACTS = `SELECT d.id, json_extract(d.request_json, '$.kind') AS kind, d.state,
  d.created_at AS askedAt, r.state AS restoreState,
  CASE WHEN d.state IN ('approved', 'declined') THEN d.settled_at
       WHEN d.state = 'applied' AND json_extract(d.request_json, '$.kind') = 'reset'
         THEN d.settled_at
       WHEN d.state IN ('applied', 'failed', 'unknown') THEN r.at END AS answeredAt
  FROM loop_owner_decisions d LEFT JOIN restores r
    ON r.loop_id = d.loop_id AND r.seq = d.restores_before + 1 AND r.at <= d.settled_at
      AND json_extract(d.request_json, '$.kind') = 'restore'
  WHERE d.loop_id = ?1 ORDER BY d.created_at DESC, d.rowid DESC LIMIT ${LOOP_OWNER_DECISIONS_SENT}`

/** A changed agent plan is filed without a grant, because it moves no limit of the budget. */
const GRANT_FACTS = `SELECT by_kind AS by, COUNT(*) AS count FROM loop_budget_events
  WHERE loop_id = ?1 AND kind = 'granted' AND grant_json IS NOT NULL
    AND json_extract(grant_json, '$.kind') IS NOT 'accept-unmeasured'
  GROUP BY by_kind ORDER BY by_kind`

const CHOICE_FACTS = `SELECT checkpoint_seq AS checkpoint, by_kind AS by
  FROM loop_checkpoint_choices WHERE loop_id = ?1`

const HANDOFF_FACTS = `SELECT n, attempt,
  json_extract(manifest_json, '$.policy.effective') AS effective FROM handoffs
  WHERE loop_id = ?1 ORDER BY n DESC, attempt DESC LIMIT ${LOOP_ATTEMPTS_SENT}`

const TOTAL_FACTS = `SELECT
  (SELECT COALESCE(MAX(seq), 0) FROM objective_decisions WHERE loop_id = ?1) AS decisions,
  (SELECT COALESCE(MAX(seq), 0) - COALESCE(SUM(NOT (${OF_NO_RACE})), 0)
     FROM checkpoints WHERE loop_id = ?1) AS checkpoints,
  (SELECT COALESCE(MAX(seq), 0) - COALESCE(SUM(checkpoint_seq IN (${RACE_RESULTS})), 0)
     FROM restores WHERE loop_id = ?1) AS restores,
  (SELECT COUNT(*) FROM loop_races WHERE loop_id = ?1) AS races,
  (SELECT COUNT(*) FROM loop_owner_decisions WHERE loop_id = ?1) AS ownerDecisions,
  (SELECT COUNT(*) FROM steer_notes WHERE loop_id = ?1 AND consumed_by_iteration IS NOT NULL)
    AS steerNotes`

const FactsSchema = z.object({
  attempts: z.object({ count, iterations: count, interrupted: count }),
  iterations: z.object({ unpriced: count, evaluated: count, interrupted: count, first: count }),
  recentIterations: z.array(
    z.object({ endReason: IterationEndReasonSchema.nullable(), added: count.nullable() })
  ),
  queue: z.array(z.object({ state: z.enum(['pending', 'in-flight', 'done']) })),
  checkpoints: z.array(
    z.object({
      seq: count,
      at: count,
      objectiveRevision: count,
      n: count.nullable(),
      attempt: count.nullable(),
      standing: z.string(),
      eligible: count,
      withdrawn: count
    })
  ),
  restores: z.array(
    z.object({ seq: count, at: count, checkpoint: count, source: z.string(), state: z.string() })
  ),
  /** The checkpoints of races, which attempts name when they began from one. */
  raceResults: z.array(z.object({ candidate_seq: count })),
  races: z.array(
    z.object({
      id: z.string(),
      at: count,
      trigger: z.string(),
      purpose: z.string(),
      state: z.string(),
      workers: count,
      appliedBy: z.string().nullable()
    })
  ),
  workers: z.array(z.object({ agent: z.string(), model: z.string().nullable() })),
  sessions: z.array(z.object({ n: count, attempt: count, session: count })),
  questions: z.array(
    z.object({
      id: z.string(),
      kind: z.string().nullable(),
      state: z.string(),
      askedAt: count,
      answeredAt: count.nullable(),
      restoreState: z.string().nullable()
    })
  ),
  grants: z.array(z.object({ by: z.string(), count })),
  choice: z.object({ checkpoint: count, by: z.string() }).optional(),
  handoffs: z.array(z.object({ n: count, attempt: count, effective: z.string() })),
  totals: z.object({
    decisions: count,
    checkpoints: count,
    restores: count,
    ownerDecisions: count,
    races: count,
    steerNotes: count
  })
}) satisfies z.ZodType<LoopFacts>

const AttemptSlotSchema = z.object({ n: count, attempt: count, disposition: z.string() })

function readFacts(db: Database.Database, loopId: string) {
  const one = (sql: string): unknown => db.prepare(sql).get(loopId)
  const all = (sql: string): unknown[] => db.prepare(sql).all(loopId)
  return {
    loop: one(LOOP_FACTS),
    ledger: one(LEDGER_FACTS),
    attempts: one(ATTEMPT_FACTS),
    iterations: one(ITERATION_FACTS),
    recentIterations: all(RECENT_FACTS),
    queue: all(QUEUE_FACTS),
    checkpoints: all(CHECKPOINT_FACTS),
    restores: all(RESTORE_FACTS),
    raceResults: all(RACE_RESULTS),
    races: all(RACE_FACTS),
    workers: all(WORKER_FACTS),
    sessions: all(SESSION_FACTS),
    questions: all(QUESTION_FACTS),
    grants: all(GRANT_FACTS),
    choice: one(CHOICE_FACTS),
    handoffs: all(HANDOFF_FACTS),
    totals: one(TOTAL_FACTS)
  }
}

/** The loop's own random ID keeps a plugin from testing guesses at the text among the facts. */
function revisionOf(loopId: string, facts: ReturnType<typeof readFacts> | 'unreadable'): string {
  return operationDigest([RECORD_VERSION, loopId, facts])
}

/** A damaged row must not hide the project's other loops; reading its loop says what is wrong. */
function listedRevision(db: Database.Database, loopId: string): string {
  try {
    return revisionOf(loopId, readFacts(db, loopId))
  } catch {
    return revisionOf(loopId, 'unreadable')
  }
}

type OwnsWorkspace = (worktreeId: string) => boolean

/** What this host's loops did, read from their own rows. It never writes, or starts Loops. */
export class LoopHistory {
  private readonly attempts: LoopAttemptStore

  constructor(
    private readonly database: LoopRecordsDatabase,
    /** Its own instance, so reading history never pushes a running loop out of the driver's. */
    private readonly ledgers: Pick<LoopBudgetStore, 'read' | 'exists'>
  ) {
    this.attempts = new LoopAttemptStore(database)
  }

  list(query: LoopHistoryListQuery, owns: OwnsWorkspace): LoopHistoryPage {
    const db = this.database.connection()
    const { items, cursor } = pageAfter(this.loopsOf(query.projectKey, owns), query, ({ id }) => id)
    return {
      items: items.map(({ id, loopId }) => ({ id, revision: listedRevision(db, loopId) })),
      cursor
    }
  }

  read({ projectKey, id }: LoopHistoryReadQuery, owns: OwnsWorkspace): LoopRecord {
    const found = this.loopsOf(projectKey, owns).find((loop) => loop.id === id)
    if (!found) {
      throw new Error('loop_not_found')
    }
    try {
      return this.recordOf(id, found.loopId)
    } catch (error) {
      console.warn(`[loops] could not read the history of loop ${found.loopId}:`, error)
      throw new Error('loop_unreadable', { cause: error })
    }
  }

  private recordOf(id: string, loopId: string): LoopRecord {
    const db = this.database.connection()
    const facts = readFacts(db, loopId)
    const loop = toStoredLoop(
      db.prepare(`SELECT ${LOOP_READ_COLUMNS} FROM loops WHERE id = ?`).get(loopId)
    )
    const hasLedger = loop.config.adaptive !== undefined || this.ledgers.exists(loopId)
    return record.parse(
      loopRecordOf({
        id,
        revision: revisionOf(loopId, facts),
        loop,
        facts: FactsSchema.parse(facts),
        ledger: hasLedger ? this.ledgers.read(loop) : null,
        attempts: this.attempts.list(loopId, LOOP_ATTEMPTS_SENT).attempts,
        // one more than is sent, for what came before the oldest
        slots: db
          .prepare(
            `SELECT n, attempt, disposition FROM loop_attempts WHERE loop_id = ?
             ORDER BY n DESC, attempt DESC LIMIT ?`
          )
          .all(loopId, LOOP_ATTEMPTS_SENT + 1)
          .map((row) => AttemptSlotSchema.parse(row)),
        decisions: readDecisions(db, loopId, LOOP_DECISIONS_SENT)
      })
    )
  }

  /** The project's loops on this host, oldest first. */
  private loopsOf(projectKey: string, owns: OwnsWorkspace): { id: string; loopId: string }[] {
    return this.database
      .connection()
      .prepare('SELECT id, worktree_id FROM loops WHERE execution_host_id = ? ORDER BY rowid')
      .all(LOCAL_EXECUTION_HOST_ID)
      .map((row) => LoopIdentitySchema.parse(row))
      .filter((loop) => owns(loop.worktree_id))
      .map((loop) => ({ id: operationDigest([projectKey, loop.id]), loopId: loop.id }))
  }
}
