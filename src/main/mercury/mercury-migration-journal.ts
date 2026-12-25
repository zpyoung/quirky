// The host's record of your migration decision, the preview you joined and each run that moved
// supervisors between engines. Written after every step, so a run cut short by a crash or a quit is
// found again as interrupted instead of being finished or repeated on its own.

import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  MERCURY_MIGRATION_DECISION_VALUES,
  MERCURY_MIGRATION_SLOT_RESULT_VALUES,
  type MercuryMigrationRun
} from '../../shared/mercury-migration'
import {
  MERCURY_ENGINE_VALUES,
  MERCURY_PROFILE_BLOCK_VALUES,
  MERCURY_ROLE_VALUES
} from '../../shared/mercury-profiles'

const JOURNAL_FILE = 'mercury-migration.json'
const KEPT_RUNS = 20

const runSlotSchema = z.strictObject({
  profileKey: z.string().regex(/^[0-9a-f]{24}$/),
  role: z.enum(MERCURY_ROLE_VALUES),
  botId: z.string().nullable(),
  from: z.enum(MERCURY_ENGINE_VALUES),
  to: z.enum(MERCURY_ENGINE_VALUES),
  result: z.enum(MERCURY_MIGRATION_SLOT_RESULT_VALUES),
  block: z
    .enum([...MERCURY_PROFILE_BLOCK_VALUES, 'spend-limit-reached', 'spend-record-unavailable'])
    .nullable(),
  ambiguous: z.number().int().min(0).nullable(),
  // a record written before spend was snapshotted reads as unknown, never as nothing held
  unresolved: z
    .strictObject({
      inFlightCalls: z.number().int().min(0),
      uncertainCalls: z.number().int().min(0),
      heldMicros: z.number().int().min(0),
      unknownCost: z.boolean().optional()
    })
    .nullable()
    .default(null),
  stopConfirmed: z.boolean().nullable().default(null)
})

const runSchema = z.strictObject({
  correlationId: z.string().uuid(),
  direction: z.enum(['to-mercury', 'to-claude']),
  phase: z.enum(['running', 'done', 'interrupted']),
  startedAt: z.number(),
  finishedAt: z.number().nullable(),
  slots: z.array(runSlotSchema)
})

const journalSchema = z.strictObject({
  version: z.literal(1),
  previewEnrolled: z.boolean(),
  decision: z.enum(MERCURY_MIGRATION_DECISION_VALUES),
  decidedAt: z.number().nullable(),
  /** Newest first. */
  runs: z.array(runSchema).max(KEPT_RUNS)
})
export type MercuryMigrationJournalState = z.infer<typeof journalSchema>

const EMPTY: MercuryMigrationJournalState = {
  version: 1,
  previewEnrolled: false,
  decision: 'undecided',
  decidedAt: null,
  runs: []
}

export class MercuryMigrationJournalUnreadableError extends Error {
  constructor() {
    super("Quirky couldn't read this host's Mercury migration record.")
  }
}

/** One private file beside the profile registry. An unreadable or newer file is never written over:
 *  it fails closed until moving back to Claude sets it aside, keeping it for diagnosis. */
export class MercuryMigrationJournal {
  private cache: MercuryMigrationJournalState | null = null

  constructor(private readonly root: string) {}

  read(): MercuryMigrationJournalState {
    if (this.cache) {
      return this.cache
    }
    let text: string
    try {
      text = readFileSync(join(this.root, JOURNAL_FILE), 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        this.cache = EMPTY
        return EMPTY
      }
      throw new MercuryMigrationJournalUnreadableError()
    }
    const parsed = journalSchema.safeParse(parseJson(text))
    if (!parsed.success) {
      throw new MercuryMigrationJournalUnreadableError()
    }
    this.cache = parsed.data
    return parsed.data
  }

  readable(): boolean {
    try {
      this.read()
      return true
    } catch {
      return false
    }
  }

  update(
    change: (state: MercuryMigrationJournalState) => Partial<MercuryMigrationJournalState>
  ): MercuryMigrationJournalState {
    const current = this.read()
    const next = journalSchema.parse({ ...current, ...change(current) })
    this.write(next)
    return next
  }

  /** Adds `run` as the newest, or replaces the run with its correlation id. */
  putRun(run: MercuryMigrationRun): MercuryMigrationJournalState {
    return this.update((state) => ({
      runs: [run, ...state.runs.filter((kept) => kept.correlationId !== run.correlationId)].slice(
        0,
        KEPT_RUNS
      )
    }))
  }

  /** A run still marked running was cut short by a crash or quit before this process started. */
  markInterrupted(): MercuryMigrationRun | null {
    const running = this.read().runs.find((run) => run.phase === 'running')
    if (!running) {
      return null
    }
    const interrupted: MercuryMigrationRun = { ...running, phase: 'interrupted' }
    this.putRun(interrupted)
    return interrupted
  }

  /** Moves an unreadable record aside, never deleting it, so a fresh one can be written. */
  setAside(now: number): string {
    const kept = `${JOURNAL_FILE}.unreadable-${now}-${randomUUID().slice(0, 8)}`
    try {
      renameSync(join(this.root, JOURNAL_FILE), join(this.root, kept))
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error
      }
    }
    this.cache = null
    return kept
  }

  private write(state: MercuryMigrationJournalState): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const temporary = join(this.root, `.${JOURNAL_FILE}.${randomUUID()}`)
    writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 })
    renameSync(temporary, join(this.root, JOURNAL_FILE))
    this.cache = state
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
