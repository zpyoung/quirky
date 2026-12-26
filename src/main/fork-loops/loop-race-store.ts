import { z } from 'zod'
import {
  isRaceOpen,
  isRaceWaiting,
  type RacePurpose,
  type RaceState,
  type RaceWorkerState
} from '../../shared/fork-loops/loop-race'
import type { LoopRaceConfig, RaceApproach } from '../../shared/fork-loops/loop-race-config'
import type Database from '../sqlite/sync-database'
import { moveActionRevision } from './loop-action-revision'
import { LoopStoreError, type LoopDatabase } from './loop-database'
import { nullableJson } from './loop-json-columns'
import { writeLoopRecords } from './loop-database-write'
import {
  raceOfScope,
  StoredRaceSchema,
  StoredRaceWorkerSchema,
  StoredRaceWorkspaceSchema,
  type StoredRace,
  type StoredRaceWorker,
  type StoredRaceWorkspace
} from './loop-race-records'

/** Another writer moved the race on, so this one must stop without doing anything more. */
export class LoopRaceMovedOnError extends Error {
  constructor(raceId: string) {
    super(`race ${raceId} has moved on`)
    this.name = 'LoopRaceMovedOnError'
  }
}

export type RacePatch = Partial<
  Pick<
    StoredRace,
    | 'reason'
    | 'wave'
    | 'start'
    | 'startMeasured'
    | 'report'
    | 'selected'
    | 'restoresBefore'
    | 'deadlineAt'
  >
>
export type RaceWorkerPatch = Partial<
  Omit<StoredRaceWorker, 'raceId' | 'lane' | 'wave' | 'opId' | 'state' | 'asked'>
>
type WorkspacePatch = Partial<
  Pick<StoredRaceWorkspace, 'worktreeId' | 'path' | 'state' | 'keptReason'>
>

const RowSchema = z.record(z.string(), z.unknown())
const parsed = (value: unknown): unknown => (typeof value === 'string' ? JSON.parse(value) : null)

function toRace(raw: unknown): StoredRace {
  const row = RowSchema.parse(raw)
  return StoredRaceSchema.parse({
    ...row,
    loopId: row.loop_id,
    trigger: row.source,
    compareWith: row.compare_with,
    config: parsed(row.config_json),
    start: parsed(row.start_json),
    startMeasured: parsed(row.start_measured_json),
    report: parsed(row.report_json),
    restoresBefore: row.restores_before,
    createdAt: row.created_at,
    deadlineAt: row.deadline_at,
    endedAt: row.ended_at
  })
}

function toWorker(raw: unknown): StoredRaceWorker {
  const row = RowSchema.parse(raw)
  return StoredRaceWorkerSchema.parse({
    ...row,
    raceId: row.race_id,
    opId: row.op_id,
    asked: parsed(row.asked_json),
    ran: parsed(row.ran_json),
    parentSeq: row.parent_seq,
    candidateSeq: row.candidate_seq,
    contents: parsed(row.contents_json),
    duplicateOf: row.duplicate_of,
    measured: parsed(row.measured_json),
    diff: parsed(row.diff_json),
    startedAt: row.started_at,
    endedAt: row.ended_at,
    activeMs: row.active_ms
  })
}

function toWorkspace(raw: unknown): StoredRaceWorkspace {
  const row = RowSchema.parse(raw)
  return StoredRaceWorkspaceSchema.parse({
    ...row,
    raceId: row.race_id,
    commit: row.commit_id,
    worktreeId: row.worktree_id,
    keptReason: row.kept_reason
  })
}

const RACE_COLUMNS = {
  reason: 'reason',
  wave: 'wave',
  start: 'start_json',
  startMeasured: 'start_measured_json',
  report: 'report_json',
  selected: 'selected',
  restoresBefore: 'restores_before',
  deadlineAt: 'deadline_at'
} as const satisfies Record<keyof RacePatch, string>

const WORKER_COLUMNS = {
  reason: 'reason',
  ran: 'ran_json',
  parentSeq: 'parent_seq',
  candidateSeq: 'candidate_seq',
  contents: 'contents_json',
  duplicateOf: 'duplicate_of',
  measured: 'measured_json',
  diff: 'diff_json',
  startedAt: 'started_at',
  endedAt: 'ended_at',
  activeMs: 'active_ms'
} as const satisfies Record<keyof RaceWorkerPatch, string>

const WORKSPACE_COLUMNS = {
  worktreeId: 'worktree_id',
  path: 'path',
  state: 'state',
  keptReason: 'kept_reason'
} as const satisfies Record<keyof WorkspacePatch, string>

function assignments(
  columns: Readonly<Record<string, string>>,
  patch: Readonly<Record<string, unknown>>
): [string, Database.BindValue][] {
  return Object.entries(patch).flatMap<[string, Database.BindValue]>(([key, value]) => {
    const column = columns[key]
    if (column === undefined || value === undefined) {
      return []
    }
    const isPlain = value === null || typeof value === 'string' || typeof value === 'number'
    return [[column, isPlain ? value : nullableJson(value)]]
  })
}

const setList = (pairs: readonly [string, Database.BindValue][]): string =>
  pairs.map(([column]) => `${column} = ?`).join(', ')
const valuesOf = (pairs: readonly [string, Database.BindValue][]): Database.BindValue[] =>
  pairs.map(([, value]) => value)

/** What such a worker saved is no copy of the start or of another result. */
const KEEPS_FILES: ReadonlySet<RaceWorkerState> = new Set(['submitted', 'checked', 'unverified'])

/** Races, their workers and the worktrees made for them. Each step is stored before it happens. */
export class LoopRaceStore {
  constructor(
    private readonly database: LoopDatabase,
    private readonly now: () => number = Date.now
  ) {}

  /** Several race, ledger and checkpoint writes that must land together. */
  atomically<T>(operation: () => T): T {
    return writeLoopRecords(this.database, operation)
  }

  create(
    loopId: string,
    race: {
      id: string
      config: LoopRaceConfig
      purpose: RacePurpose
      trigger: StoredRace['trigger']
      compareWith: string | null
    }
  ): StoredRace {
    return writeLoopRecords(this.database, (db) => {
      if (this.openRace(loopId)) {
        throw new LoopStoreError('loop_invalid_transition', "This loop's last race isn't finished.")
      }
      // a request made against what the person saw before this race must not start another one
      moveActionRevision(db, loopId)
      db.prepare(
        `INSERT INTO loop_races (id, loop_id, revision, state, purpose, source, compare_with,
           config_json, wave, created_at) VALUES (?, ?, 0, 'requested', ?, ?, ?, ?, 1, ?)`
      ).run(
        race.id,
        loopId,
        race.purpose,
        race.trigger,
        race.compareWith,
        JSON.stringify(race.config),
        this.now()
      )
      return this.require(race.id)
    })
  }

  get(raceId: string): StoredRace | null {
    const row = this.read('SELECT * FROM loop_races WHERE id = ?', raceId)
    return row ? toRace(row) : null
  }

  require(raceId: string): StoredRace {
    const race = this.get(raceId)
    if (!race) {
      throw new LoopStoreError('loop_not_found', `Race ${raceId} not found`)
    }
    return race
  }

  /** Oldest first. */
  list(loopId: string): StoredRace[] {
    return this.readAll(
      'SELECT * FROM loop_races WHERE loop_id = ? ORDER BY created_at ASC, rowid ASC',
      loopId
    ).map(toRace)
  }

  openRace(loopId: string): StoredRace | null {
    return this.list(loopId).find(isRaceOpen) ?? null
  }

  /** Moves the race on from exactly the row the caller read; anyone who comes later must stop. */
  move(race: StoredRace, state: RaceState, patch: RacePatch = {}): StoredRace {
    return writeLoopRecords(this.database, (db) => {
      const ended = isRaceOpen({ state }) ? null : (race.endedAt ?? this.now())
      const pairs = assignments(RACE_COLUMNS, patch)
      const { changes } = db
        .prepare(
          `UPDATE loop_races SET ${pairs.length > 0 ? `${setList(pairs)}, ` : ''}state = ?,
             ended_at = ?, revision = revision + 1 WHERE id = ? AND state = ? AND revision = ?`
        )
        .run(...valuesOf(pairs), state, ended, race.id, race.state, race.revision)
      if (changes !== 1) {
        throw new LoopRaceMovedOnError(race.id)
      }
      if (isRaceWaiting(race)) {
        moveActionRevision(db, race.loopId)
      }
      return this.require(race.id)
    })
  }

  /** Tells clients to read the race again when only one of its workers changed. */
  touch(raceId: string): void {
    writeLoopRecords(this.database, (db) => {
      db.prepare('UPDATE loop_races SET revision = revision + 1 WHERE id = ?').run(raceId)
    })
  }

  addWorkers(
    raceId: string,
    workers: readonly { lane: number; wave: number; opId: string; asked: RaceApproach }[]
  ): void {
    writeLoopRecords(this.database, (db) => {
      const insert = db.prepare(
        `INSERT INTO loop_race_workers (race_id, lane, wave, op_id, state, asked_json)
         VALUES (?, ?, ?, ?, 'reserved', ?)`
      )
      for (const { lane, wave, opId, asked } of workers) {
        insert.run(raceId, lane, wave, opId, JSON.stringify(asked))
      }
    })
  }

  /** In lane order. */
  workers(raceId: string): StoredRaceWorker[] {
    return this.readAll(
      'SELECT * FROM loop_race_workers WHERE race_id = ? ORDER BY lane ASC',
      raceId
    ).map(toWorker)
  }

  worker(raceId: string, lane: number): StoredRaceWorker {
    const row = this.read(
      'SELECT * FROM loop_race_workers WHERE race_id = ? AND lane = ?',
      raceId,
      lane
    )
    if (!row) {
      throw new LoopStoreError('loop_not_found', `Race ${raceId} has no worker ${lane}`)
    }
    return toWorker(row)
  }

  workerByOp(opId: string): StoredRaceWorker | null {
    const row = this.read('SELECT * FROM loop_race_workers WHERE op_id = ?', opId)
    return row ? toWorker(row) : null
  }

  moveWorker(
    { raceId, lane, state: from }: Pick<StoredRaceWorker, 'raceId' | 'lane' | 'state'>,
    state: RaceWorkerState,
    patch: RaceWorkerPatch = {}
  ): StoredRaceWorker {
    return writeLoopRecords(this.database, (db) => {
      const pairs = assignments(WORKER_COLUMNS, patch)
      const { changes } = db
        .prepare(
          `UPDATE loop_race_workers SET ${pairs.length > 0 ? `${setList(pairs)}, ` : ''}state = ?
           WHERE race_id = ? AND lane = ? AND state = ?`
        )
        .run(...valuesOf(pairs), state, raceId, lane, from)
      if (changes !== 1) {
        throw new LoopRaceMovedOnError(raceId)
      }
      return this.worker(raceId, lane)
    })
  }

  /** Files that a worktree is about to be made, so one that outlives a crash can be recognised. */
  addWorkspace(
    workspace: Pick<StoredRaceWorkspace, 'marker' | 'raceId' | 'use' | 'lane' | 'commit'>
  ): void {
    writeLoopRecords(this.database, (db) => {
      db.prepare(
        `INSERT INTO loop_race_workspaces (marker, race_id, use, lane, commit_id, state)
         VALUES (?, ?, ?, ?, ?, 'creating')`
      ).run(workspace.marker, workspace.raceId, workspace.use, workspace.lane, workspace.commit)
    })
  }

  updateWorkspace(marker: string, patch: WorkspacePatch): void {
    writeLoopRecords(this.database, (db) => {
      const pairs = assignments(WORKSPACE_COLUMNS, patch)
      db.prepare(`UPDATE loop_race_workspaces SET ${setList(pairs)} WHERE marker = ?`).run(
        ...valuesOf(pairs),
        marker
      )
    })
  }

  workspaces(raceId: string): StoredRaceWorkspace[] {
    return this.readAll(
      'SELECT * FROM loop_race_workspaces WHERE race_id = ? ORDER BY rowid ASC',
      raceId
    ).map(toWorkspace)
  }

  /** The races whose results are kept: the last one, and the one it is compared with. */
  private keptRaces(loopId: string): StoredRace[] {
    const races = this.list(loopId)
    const last = races.at(-1)
    return races.filter(({ id }) => id === last?.id || id === last?.compareWith)
  }

  /** Checkpoints of races whose files a person can still compare, apply or copy out. */
  wantedCheckpoints(loopId: string): number[] {
    return this.keptRaces(loopId).flatMap((race) => [
      ...(race.start ? [race.start.checkpoint] : []),
      ...this.savedResults(race)
    ])
  }

  /**
   * The different results whose files are kept, also those that can't be applied or that nobody could
   * check: they were paid for, and their worktrees are gone.
   */
  savedResults(race: Pick<StoredRace, 'id' | 'loopId'>): number[] {
    return this.keptRaces(race.loopId).some(({ id }) => id === race.id)
      ? this.workers(race.id).flatMap(({ state, candidateSeq }) =>
          candidateSeq !== null && KEEPS_FILES.has(state) ? [candidateSeq] : []
        )
      : []
  }

  /** The checkpoint a race's results are counted from; null for a checkpoint no race filed. */
  startOf(scope: string): number | null {
    const raceId = raceOfScope(scope)
    return raceId === null ? null : (this.get(raceId)?.start?.checkpoint ?? null)
  }

  private read(sql: string, ...values: Database.BindValue[]): unknown {
    return this.database
      .connection()
      .prepare(sql)
      .get(...values)
  }

  private readAll(sql: string, ...values: Database.BindValue[]): unknown[] {
    return this.database
      .connection()
      .prepare(sql)
      .all(...values)
  }
}
