import { z } from 'zod'
import { LoopAgentStepSchema } from '../../shared/fork-loops/loop-agent-plan'
import { LoopAttemptSignalSchema } from '../../shared/fork-loops/loop-attempt-signals'
import { LoopStrategySkipSchema } from '../../shared/fork-loops/loop-strategy-decision'
import type Database from '../sqlite/sync-database'
import {
  insertSession,
  readSession,
  readSessions,
  readWorkingSession,
  recordOlderBuildsPane,
  setSessionPane,
  setSessionState,
  type LoopAgentSession,
  type LoopSessionBinding,
  type LoopSessionPane
} from './loop-agent-sessions'
import type { StoredLoop } from './loop-database'
import { writeLoopRecords, type LoopRecordsDatabase } from './loop-database-write'

const TriggerSchema = z.object({
  kind: z.enum(['stalled', 'low-value', 'scheduled', 'settings']),
  /** The attempts it rests on. */
  attempts: z.array(z.object({ n: z.number(), attempt: z.number() })),
  /** Seen at the time. They caused nothing. */
  signals: z.array(LoopAttemptSignalSchema),
  /** What the agents said they had tried since the last gain. Their own words, redacted. */
  approaches: z.array(z.string()).optional()
})
export type LoopChangeTrigger = z.infer<typeof TriggerSchema>

const ChangeStateSchema = z.enum([
  'launching',
  'launched',
  'releasing',
  'blocked',
  'done',
  'failed',
  'abandoned',
  'skipped'
])
type LoopChangeState = z.infer<typeof ChangeStateSchema>

const ChangeRowSchema = z.object({
  seq: z.number(),
  step: LoopAgentStepSchema,
  from_session: z.number(),
  to_member: z.string(),
  to_session: z.number().nullable(),
  trigger_json: z.string(),
  skipped_json: z.string(),
  scope: z.string(),
  claim: z.string().nullable(),
  objective_revision: z.number(),
  config_revision: z.number(),
  restore_epoch: z.number(),
  after_n: z.number(),
  state: ChangeStateSchema,
  confirmed_by_person: z.number(),
  detail: z.string().nullable(),
  at: z.number(),
  ended_at: z.number().nullable()
})
const CountRowSchema = z.object({ value: z.number() })

/** What a change was decided about. It is dropped when any of it moves before the old agent ends. */
export type LoopChangeBasis = {
  scope: string
  claim: string | null
  objectiveRevision: number
  configRevision: number
  restoreEpoch: number
  /** The iteration that had settled last. */
  afterN: number
}

export type NewLoopAgentChange = LoopChangeBasis & {
  step: z.infer<typeof LoopAgentStepSchema>
  toMember: string
  trigger: LoopChangeTrigger
  skipped: z.infer<typeof LoopStrategySkipSchema>[]
}

/** One reset, new approach or rotation. At most one per loop is still open. */
export type LoopAgentChange = NewLoopAgentChange & {
  seq: number
  fromSession: number
  toSession: number | null
  state: LoopChangeState
  /** A person resumed the loop after being told its old agent couldn't be seen to stop. */
  isConfirmedByPerson: boolean
  detail: string | null
  at: number
  endedAt: number | null
}

const OPEN_STATES: ReadonlySet<LoopChangeState> = new Set([
  'launching',
  'launched',
  'releasing',
  'blocked'
])

function toChange(raw: unknown): LoopAgentChange {
  const row = ChangeRowSchema.parse(raw)
  return {
    seq: row.seq,
    step: row.step,
    fromSession: row.from_session,
    toMember: row.to_member,
    toSession: row.to_session,
    trigger: TriggerSchema.parse(JSON.parse(row.trigger_json)),
    skipped: z.array(LoopStrategySkipSchema).parse(JSON.parse(row.skipped_json)),
    scope: row.scope,
    claim: row.claim,
    objectiveRevision: row.objective_revision,
    configRevision: row.config_revision,
    restoreEpoch: row.restore_epoch,
    afterN: row.after_n,
    state: row.state,
    isConfirmedByPerson: row.confirmed_by_person === 1,
    detail: row.detail,
    at: row.at,
    endedAt: row.ended_at
  }
}

/** Whether a change uses up one of `maxChanges`. One a person asked for by editing doesn't. */
export function countsAsChange({
  state,
  trigger
}: Pick<LoopAgentChange, 'state' | 'trigger'>): boolean {
  return (state === 'done' || state === 'failed') && trigger.kind !== 'settings'
}

/** The changes of a loop's agent and session, each step stored before what it does. */
export class LoopAgentChangeStore {
  constructor(
    private readonly database: LoopRecordsDatabase,
    private readonly now: () => number = Date.now
  ) {}

  /** Several writes that must land together, other stores' included. */
  atomically<T>(operation: () => T): T {
    return writeLoopRecords(this.database, operation)
  }

  /** Oldest first. */
  sessions(loopId: string): LoopAgentSession[] {
    return readSessions(this.database.connection(), loopId)
  }

  session(loopId: string, seq: number): LoopAgentSession | null {
    return readSession(this.database.connection(), loopId, seq)
  }

  /** The session that works for the loop, or is being ended. */
  working(loopId: string): LoopAgentSession | null {
    return readWorkingSession(this.database.connection(), loopId)
  }

  /** Oldest first. */
  changes(loopId: string): LoopAgentChange[] {
    return this.database
      .connection()
      .prepare('SELECT * FROM loop_agent_changes WHERE loop_id = ? ORDER BY seq ASC')
      .all(loopId)
      .map(toChange)
  }

  open(loopId: string): LoopAgentChange | null {
    return this.changes(loopId).find(({ state }) => OPEN_STATES.has(state)) ?? null
  }

  /** Call before a loop decides anything: an older build may have started its agent again. */
  adoptPane(loop: StoredLoop): void {
    this.write((db) => recordOlderBuildsPane(db, loop, this.now()))
  }

  /** Files the intent to start a new agent, before anything is started. */
  begin(loopId: string, change: NewLoopAgentChange, binding: LoopSessionBinding): LoopAgentChange {
    return this.write((db) => {
      const toSession = insertSession(
        db,
        loopId,
        { member: change.toMember, binding, state: 'starting' },
        this.now()
      )
      return this.insert(db, loopId, { ...change, toSession, state: 'launching' })
    })
  }

  /** Files a step that starts no agent, or one that couldn't be taken. */
  record(loopId: string, change: NewLoopAgentChange, state: 'done' | 'skipped'): LoopAgentChange {
    return this.write((db) => this.insert(db, loopId, { ...change, toSession: null, state }))
  }

  launched(loopId: string, change: LoopAgentChange, pane: LoopSessionPane): void {
    this.write((db) => {
      this.move(db, loopId, change, ['launching'], { state: 'launched', detail: null })
      setSessionPane(db, loopId, this.newSession(change), pane)
    })
  }

  /** The point of no return: from here on the old agent is ended and the new one takes over. */
  releasing(loopId: string, change: LoopAgentChange): void {
    this.write((db) => {
      this.move(db, loopId, change, ['launched'], { state: 'releasing', detail: null })
      this.setSession(db, loopId, change.fromSession, 'releasing', null)
    })
  }

  blocked(loopId: string, change: LoopAgentChange, detail: string): void {
    this.write((db) => {
      this.move(db, loopId, change, ['releasing', 'blocked'], { state: 'blocked', detail })
      db.prepare(
        'UPDATE loop_agent_changes SET confirmed_by_person = 0 WHERE loop_id = ? AND seq = ?'
      ).run(loopId, change.seq)
    })
  }

  /** `proof` says how the old agent is known to be gone. */
  done(loopId: string, change: LoopAgentChange, proof: 'exited' | 'confirmed-by-person'): void {
    this.write((db) => {
      this.move(db, loopId, change, ['releasing', 'blocked'], { state: 'done', detail: null })
      this.setSession(db, loopId, change.fromSession, 'released', proof)
      this.setSession(db, loopId, this.newSession(change), 'active', null)
    })
  }

  /** Ends a change that keeps the old agent. */
  ended(
    loopId: string,
    change: LoopAgentChange,
    as: { state: 'failed' | 'abandoned'; detail: string },
    session: { state: 'failed' | 'released' | 'lost'; detail: string }
  ): void {
    this.write((db) => {
      this.move(db, loopId, change, [...OPEN_STATES], as)
      this.setSession(db, loopId, this.newSession(change), session.state, session.detail)
      if (this.session(loopId, change.fromSession)?.state === 'releasing') {
        this.setSession(db, loopId, change.fromSession, 'active', null)
      }
    })
  }

  /** A person who was told the old agent may still run has said to go on. */
  confirmStopped(loopId: string): void {
    this.write((db) =>
      db
        .prepare(
          `UPDATE loop_agent_changes SET confirmed_by_person = 1
           WHERE loop_id = ? AND state = 'blocked'`
        )
        .run(loopId)
    )
  }

  /** What didn't start since a person last resumed the loop; they may have fixed it since. */
  failedStarts(loopId: string): LoopSessionBinding[] {
    const cleared = CountRowSchema.parse(
      this.database
        .connection()
        .prepare('SELECT failed_starts_cleared_through AS value FROM loops WHERE id = ?')
        .get(loopId)
    ).value
    return this.sessions(loopId)
      .filter(({ seq, state }) => state === 'failed' && seq > cleared)
      .map(({ binding }) => binding)
  }

  clearFailedStarts(loopId: string): void {
    this.write((db) =>
      db
        .prepare(
          `UPDATE loops SET failed_starts_cleared_through =
             (SELECT COALESCE(MAX(seq), 0) FROM loop_agent_sessions WHERE loop_id = loops.id)
           WHERE id = ?`
        )
        .run(loopId)
    )
  }

  private write<T>(operation: (db: Database.Database) => T): T {
    return writeLoopRecords(this.database, operation)
  }

  private newSession({ seq, toSession }: LoopAgentChange): number {
    if (toSession === null) {
      throw new Error(`Agent change ${seq} started no session`)
    }
    return toSession
  }

  private setSession(
    db: Database.Database,
    loopId: string,
    seq: number,
    state: LoopAgentSession['state'],
    detail: string | null
  ): void {
    setSessionState(db, loopId, seq, { state, detail, at: this.now() })
  }

  private insert(
    db: Database.Database,
    loopId: string,
    change: NewLoopAgentChange & Pick<LoopAgentChange, 'state' | 'toSession'>
  ): LoopAgentChange {
    const working = readWorkingSession(db, loopId)
    if (!working) {
      throw new Error(`Loop ${loopId} has no agent session to change from`)
    }
    const at = this.now()
    const stored: LoopAgentChange = {
      ...change,
      seq: (this.changes(loopId).at(-1)?.seq ?? 0) + 1,
      fromSession: working.seq,
      isConfirmedByPerson: false,
      detail: null,
      at,
      endedAt: OPEN_STATES.has(change.state) ? null : at
    }
    db.prepare(
      `INSERT INTO loop_agent_changes (loop_id, seq, step, from_session, to_member, to_session,
         trigger_json, skipped_json, scope, claim, objective_revision, config_revision,
         restore_epoch, after_n, state, at, ended_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      loopId,
      stored.seq,
      stored.step,
      stored.fromSession,
      stored.toMember,
      stored.toSession,
      JSON.stringify(stored.trigger),
      JSON.stringify(stored.skipped),
      stored.scope,
      stored.claim,
      stored.objectiveRevision,
      stored.configRevision,
      stored.restoreEpoch,
      stored.afterN,
      stored.state,
      stored.at,
      stored.endedAt
    )
    return stored
  }

  private move(
    db: Database.Database,
    loopId: string,
    { seq }: LoopAgentChange,
    from: readonly LoopChangeState[],
    to: { state: LoopChangeState; detail: string | null }
  ): void {
    const { changes } = db
      .prepare(
        `UPDATE loop_agent_changes SET state = ?, detail = ?, ended_at = ?
         WHERE loop_id = ? AND seq = ? AND state IN (${from.map(() => '?').join(', ')})`
      )
      .run(to.state, to.detail, OPEN_STATES.has(to.state) ? null : this.now(), loopId, seq, ...from)
    if (Number(changes) !== 1) {
      throw new Error(`Agent change ${seq} of loop ${loopId} can't become ${to.state} now`)
    }
  }
}
