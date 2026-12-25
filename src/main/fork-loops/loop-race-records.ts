import { z } from 'zod'
import {
  AdaptiveLoopConfigSchema,
  ObjectiveRevisionSchema
} from '../../shared/fork-loops/adaptive-objective'
import {
  RaceBindingSchema,
  RaceMeasurementSchema,
  RacePurposeSchema,
  RaceStateSchema,
  RaceWorkerStateSchema,
  type RaceWorkerState
} from '../../shared/fork-loops/loop-race'
import { LoopRaceConfigSchema, RaceApproachSchema } from '../../shared/fork-loops/loop-race-config'
import { LoopHandoffConfigSchema } from '../../shared/fork-loops/loop-handoff'
import { DiffStatsSchema } from '../../shared/fork-loops/loop-types'

const RACE_SCOPE = 'race:'

/** The evidence scope of everything a race files, which keeps it out of the loop's own results. */
export function raceScope(raceId: string): string {
  return `${RACE_SCOPE}${raceId}`
}

export function raceOfScope(scope: string): string | null {
  return scope.startsWith(RACE_SCOPE) ? scope.slice(RACE_SCOPE.length) : null
}

/** What a setup script came to in a new worktree: `off` is the repository's own choice. */
export const RaceSetupOutcomeSchema = z.enum(['ran', 'none', 'off'])
export type RaceSetupOutcome = z.infer<typeof RaceSetupOutcomeSchema>

/** Names files by content: a git tree without the loop's notes, and a digest of named outputs. */
export const RaceContentsSchema = z
  .object({ tree: z.string(), outputs: z.string().nullable() })
  .strict()
export type RaceContents = z.infer<typeof RaceContentsSchema>

/** The files and exact copies the loop names for its workers: references only, never their content. */
export const RaceInputsSchema = LoopHandoffConfigSchema.pick({
  policy: true,
  artifacts: true,
  resources: true
}).required()
export type RaceInputs = z.infer<typeof RaceInputsSchema>

/** What every worker and every check starts from. Nothing changes it once it is stored. */
export const RaceStartSchema = z
  .object({
    /** The checkpoint of the loop's files, which also says since when a change is the race's own. */
    checkpoint: z.number(),
    contents: RaceContentsSchema,
    /** The commit the workspace was at, so a worker can read the history. */
    head: z.string(),
    objective: ObjectiveRevisionSchema,
    adaptive: AdaptiveLoopConfigSchema,
    environment: z.string().nullable(),
    protectedPaths: z.array(z.string()),
    prompt: z.string(),
    inputs: RaceInputsSchema.nullable(),
    /** The handoff's names of the copies the first worker was given; null until one was. */
    copies: z.array(z.string()).nullable(),
    queueItemId: z.string().nullable(),
    /** Known once the start was measured in a worktree of its own. */
    setup: RaceSetupOutcomeSchema.nullable()
  })
  .strict()
export type RaceStart = z.infer<typeof RaceStartSchema>

/** How the results compared when the race chose. Checkpoints are named by `seq`. */
export const RaceReportSchema = z
  .object({
    /** What the results came to: `choose` leaves it to a person, with `kept` nothing beat the start. */
    kind: z.enum(['selected', 'choose', 'kept']),
    reason: z.string(),
    /** The result that came out best; it stays what it was when a person applies another one. */
    picked: z.number().nullable(),
    /** Every result a person may apply instead of keeping the files, `picked` included. */
    offered: z.array(z.number()),
    /** Named by checkpoint, the start's included. */
    standings: z.record(
      z.string(),
      z.object({
        standing: z.enum([
          'frontier',
          'dominated',
          'infeasible',
          'inconclusive',
          'not-comparable',
          'withdrawn',
          'unreadable'
        ]),
        selectable: z.boolean()
      })
    )
  })
  .strict()
export type RaceReport = z.infer<typeof RaceReportSchema>

export const StoredRaceSchema = z.object({
  id: z.string(),
  loopId: z.string(),
  revision: z.number(),
  state: RaceStateSchema,
  reason: z.string().nullable(),
  purpose: RacePurposeSchema,
  trigger: z.enum(['person', 'stall']),
  compareWith: z.string().nullable(),
  config: LoopRaceConfigSchema,
  wave: z.number(),
  start: RaceStartSchema.nullable(),
  startMeasured: RaceMeasurementSchema.nullable(),
  report: RaceReportSchema.nullable(),
  selected: z.number().nullable(),
  /** The loop's last restore when this race was allowed to make one. */
  restoresBefore: z.number().nullable(),
  createdAt: z.number(),
  deadlineAt: z.number().nullable(),
  endedAt: z.number().nullable()
})
export type StoredRace = z.infer<typeof StoredRaceSchema>

export const StoredRaceWorkerSchema = z.object({
  raceId: z.string(),
  lane: z.number(),
  wave: z.number(),
  opId: z.string(),
  state: RaceWorkerStateSchema,
  reason: z.string().nullable(),
  asked: RaceApproachSchema,
  ran: RaceBindingSchema.nullable(),
  parentSeq: z.number().nullable(),
  candidateSeq: z.number().nullable(),
  contents: RaceContentsSchema.nullable(),
  duplicateOf: z.number().nullable(),
  measured: RaceMeasurementSchema.nullable(),
  diff: DiffStatsSchema.nullable(),
  startedAt: z.number().nullable(),
  endedAt: z.number().nullable(),
  activeMs: z.number().nullable()
})
export type StoredRaceWorker = z.infer<typeof StoredRaceWorkerSchema>

export const StoredRaceWorkspaceSchema = z.object({
  marker: z.string(),
  raceId: z.string(),
  use: z.enum(['worker', 'check']),
  lane: z.number().nullable(),
  commit: z.string(),
  worktreeId: z.string().nullable(),
  path: z.string().nullable(),
  /** `removing` until the host is seen to have deleted it; `kept` when Quirky leaves it alone. */
  state: z.enum(['creating', 'ready', 'removing', 'removed', 'kept']),
  keptReason: z.string().nullable()
})
export type StoredRaceWorkspace = z.infer<typeof StoredRaceWorkspaceSchema>

const WORKERS_AT_WORK: ReadonlySet<RaceWorkerState> = new Set([
  'reserved',
  'creating',
  'launching',
  'sent',
  'stopping',
  'stopped'
])

const MAY_RUN_AGENT: ReadonlySet<RaceWorkerState> = new Set([
  'launching',
  'sent',
  'stopping',
  'unknown-end'
])

/** Its agent runs, or nothing showed that it stopped. */
export function mayRunAgent({ state }: Pick<StoredRaceWorker, 'state'>): boolean {
  return MAY_RUN_AGENT.has(state)
}

/** Not ended: its hold, session or files still need something from the host. */
export function isWorkerOpen({ state }: Pick<StoredRaceWorker, 'state'>): boolean {
  return WORKERS_AT_WORK.has(state)
}
