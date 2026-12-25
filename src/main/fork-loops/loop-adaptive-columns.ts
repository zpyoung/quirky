import { z } from 'zod'
import { LoopBudgetConfigSchema } from '../../shared/fork-loops/loop-budget-config'
import { LoopRaceConfigSchema } from '../../shared/fork-loops/loop-race-config'
import type { LoopRevisions } from '../../shared/fork-loops/loop-owner-decision'
import type { LoopConfig, LoopState } from '../../shared/fork-loops/loop-types'
import { structuralValuesEqualIgnoringUndefined } from '../../shared/structural-value-equality'
import type Database from '../sqlite/sync-database'

/** What a loop's row holds for its budget, its races and for anyone acting on what they last saw of it. */
export type LoopAdaptiveFields = {
  /** Adaptive loops only: time spent waiting on pacing, limit resets or people. */
  externalWaitMs: number
  /** Adaptive loops only: someone asked for a pause or stop since the last resume, whatever paused it. */
  pauseRequested: boolean
  revisions: LoopRevisions
}

export const ADAPTIVE_READ_COLUMNS = `budget_json, race_json, external_wait_ms, pause_requested,
  config_revision, action_revision`

export const ADAPTIVE_ROW_SHAPE = {
  budget_json: z.string().nullable(),
  race_json: z.string().nullable(),
  external_wait_ms: z.number(),
  pause_requested: z.number(),
  config_revision: z.number(),
  action_revision: z.number()
}
type AdaptiveRow = z.infer<z.ZodObject<typeof ADAPTIVE_ROW_SHAPE>>

export function adaptiveFieldsOf(row: AdaptiveRow): LoopAdaptiveFields {
  return {
    externalWaitMs: row.external_wait_ms,
    pauseRequested: row.pause_requested === 1,
    revisions: { action: row.action_revision, config: row.config_revision }
  }
}

/** The stored config with the settings older builds can't parse as part of `config_json`. */
export function withStoredSettings(
  config: LoopConfig,
  { budget_json: budget, race_json: race }: AdaptiveRow
): LoopConfig {
  return {
    ...config,
    ...(budget === null ? {} : { budget: LoopBudgetConfigSchema.parse(JSON.parse(budget)) }),
    ...(race === null ? {} : { race: LoopRaceConfigSchema.parse(JSON.parse(race)) })
  }
}

export function adaptiveAssignments(
  patch: Partial<LoopAdaptiveFields> & { config?: LoopConfig }
): [string, Database.BindValue][] {
  const out: [string, Database.BindValue][] = []
  if (patch.config) {
    out.push(['budget_json', encodeSetting(patch.config.budget)])
    out.push(['race_json', encodeSetting(patch.config.race)])
  }
  if (patch.externalWaitMs !== undefined) {
    out.push(['external_wait_ms', patch.externalWaitMs])
  }
  if (patch.pauseRequested !== undefined) {
    out.push(['pause_requested', patch.pauseRequested ? 1 : 0])
  }
  return out
}

function encodeSetting(setting: LoopConfig['budget'] | LoopConfig['race']): string | null {
  return setting ? JSON.stringify(setting) : null
}

export function insertSettings(
  db: Database.Database,
  loopId: string,
  { budget, race }: LoopConfig
): void {
  db.prepare('UPDATE loops SET budget_json = ?, race_json = ? WHERE id = ?').run(
    encodeSetting(budget),
    encodeSetting(race),
    loopId
  )
}

/** Moves the counters that `patch` moves; see `LoopRevisions`. */
export function revisionAssignments(
  current: LoopAdaptiveFields & { config: LoopConfig; state: LoopState },
  patch: { config?: LoopConfig; state?: LoopState }
): [string, Database.BindValue][] {
  const isEdited =
    patch.config !== undefined &&
    !structuralValuesEqualIgnoringUndefined(current.config, patch.config)
  const settles = (state: LoopState): boolean => state !== 'running' && state !== 'needs-you'
  const acted =
    patch.state !== undefined &&
    patch.state !== current.state &&
    (settles(patch.state) || settles(current.state))
  const { action, config } = current.revisions
  return [
    ['action_revision', action + (isEdited || acted ? 1 : 0)],
    ['config_revision', config + (isEdited ? 1 : 0)]
  ]
}
