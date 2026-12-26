import { z } from 'zod'
import type { BudgetQuality } from '../../packages/plugin-sdk/budget-reservations'
import type { CandidateStanding } from '../../packages/plugin-sdk/objective-comparison'
import type { TuiAgent } from '../tui-agent'
import { isTuiAgent } from '../tui-agent-config'
import { LoopObservationSchema } from './adaptive-observation'
import { CheckpointMeasuresSchema } from './loop-checkpoint'
import type { RaceGain, RaceModeVerdict } from './loop-race-comparison'
import type { LoopRaceConfig, RaceApproach } from './loop-race-config'

/** `compare` never writes to the loop's workspace. */
export const RacePurposeSchema = z.enum(['apply', 'compare'])
export type RacePurpose = z.infer<typeof RacePurposeSchema>

export const RaceStateSchema = z.enum([
  'requested',
  'calibrating',
  'running',
  'checking',
  'selected',
  'applying',
  // open until a person answers
  'needs-choice',
  'conflict',
  'interrupted',
  // ended
  'applied',
  'kept',
  'compared',
  'cancelled',
  'failed'
])
export type RaceState = z.infer<typeof RaceStateSchema>

const ENDED_RACES: ReadonlySet<RaceState> = new Set([
  'applied',
  'kept',
  'compared',
  'cancelled',
  'failed'
])

const WAITING_RACES: ReadonlySet<RaceState> = new Set(['needs-choice', 'conflict', 'interrupted'])

/** Also true of a state that only a newer version knows. */
export function isRaceOpen({ state }: { state: RaceState }): boolean {
  return !ENDED_RACES.has(state)
}

/** Open, with nothing running until a person answers. */
export function isRaceWaiting({ state }: { state: RaceState }): boolean {
  return WAITING_RACES.has(state)
}

/** The results a person may still choose between, the one the race picked first. */
export function offeredResults({
  selected,
  alternatives
}: {
  selected: number | null
  alternatives: readonly number[]
}): number[] {
  return [...(selected === null ? [] : [selected]), ...alternatives]
}

/** Whether something a race had saved before it broke off can still be checked. */
export function hasSavedResults(
  state: RaceState,
  startMeasured: object | null | undefined,
  workers: readonly { state: RaceWorkerState }[]
): boolean {
  return (
    state === 'interrupted' &&
    Boolean(startMeasured) &&
    workers.some((worker) => worker.state === 'submitted' || worker.state === 'checked')
  )
}

/** What every client sees of a loop's latest race; `loops:races` has the rest. */
export const LoopRaceSummarySchema = z
  .object({
    id: z.string().min(1),
    /** Rises with every change, so a client knows when to read the races again. */
    revision: z.number().int().nonnegative(),
    state: RaceStateSchema,
    workers: z
      .object({
        total: z.number().int().min(1),
        /** Those whose agent runs, or may still run because nothing showed that it stopped. */
        working: z.number().int().nonnegative()
      })
      .strict()
  })
  .strict()
export type LoopRaceSummary = z.infer<typeof LoopRaceSummarySchema>

export const RaceWorkerStateSchema = z.enum([
  'reserved',
  'creating',
  'launching',
  'sent',
  'stopping',
  'stopped',
  'submitted',
  'checked',
  // ended without a usable result
  'duplicate',
  'unchanged',
  'unverified',
  'failed',
  'late',
  'cancelled',
  'unknown-end'
])
export type RaceWorkerState = z.infer<typeof RaceWorkerStateSchema>

const MAY_RUN_AGENT: ReadonlySet<RaceWorkerState> = new Set([
  'launching',
  'sent',
  'stopping',
  'unknown-end'
])

/** Its agent runs, or nothing showed that it stopped. */
export function mayRunAgent({ state }: { state: RaceWorkerState }): boolean {
  return MAY_RUN_AGENT.has(state)
}

/** What really ran, never what was asked for. */
export const RaceBindingSchema = z.object({
  agent: z.custom<TuiAgent>(isTuiAgent),
  model: z.string().nullable(),
  effort: z.string().nullable(),
  /** The worker's own worktree. */
  worktreeId: z.string(),
  paneKey: z.string(),
  ptyId: z.string().nullable(),
  sessionId: z.string().nullable()
})
export type RaceBinding = z.infer<typeof RaceBindingSchema>

export const RaceMeasurementSchema = z.object({
  observations: z.array(LoopObservationSchema),
  doubts: CheckpointMeasuresSchema.shape.doubts,
  elapsedMs: z.number().int().nonnegative()
})
export type RaceMeasurement = z.infer<typeof RaceMeasurementSchema>

export type RaceWorkerView = {
  lane: number
  wave: number
  opId: string
  state: RaceWorkerState
  reason: string | null
  asked: RaceApproach
  ran: RaceBinding | null
  /** The checkpoint this worker started from; null while its wave waits. */
  parent: number | null
  /** The checkpoint of its saved files. */
  candidate: number | null
  /** The lane that ended with the same files first. */
  duplicateOf: number | null
  measured: RaceMeasurement | null
  standing: CandidateStanding | null
  startedAt: number | null
  endedAt: number | null
  activeMs: number | null
  cost: { usd: number | null; heldUsd: number | null; quality: BudgetQuality | 'none' }
}

export type LoopRaceView = {
  id: string
  loopId: string
  /** Rises with every change; an answer names the one it was given for. */
  revision: number
  state: RaceState
  reason: string | null
  purpose: RacePurpose
  trigger: 'person' | 'stall'
  /** The race whose start and shares this one repeats. */
  compareWith: string | null
  config: LoopRaceConfig
  /** Null until the loop's files were saved. */
  start: { checkpoint: number; measured: RaceMeasurement | null } | null
  workers: RaceWorkerView[]
  /** What was applied, or would be; null once the race ended without it. */
  selected: number | null
  /** The comparison's own code. */
  selectionReason: string | null
  /** Its other good results, one of which a person may apply while it waits. */
  alternatives: number[]
  /** Every result whose files are still kept, so it can be exported once the race has ended. */
  saved: number[]
  /** What its best result bought, whether or not anyone applied it. */
  gain: RaceGain | null
  /** For a race that repeats another one: which of the two orders of work did better. */
  modes: RaceModeVerdict | null
  createdAt: number
  deadlineAt: number | null
  endedAt: number | null
  /** Worktrees Quirky did not remove, and why. */
  retained: { path: string; reason: string }[]
}
