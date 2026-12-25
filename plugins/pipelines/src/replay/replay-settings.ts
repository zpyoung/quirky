import { z } from 'zod'
import type { PipelinesDb } from '../store/pipelines-db'

const SETTING_KEY = 'replay_content'

export const replaySettingsSchema = z.strictObject({
  keepContent: z.boolean(),
  retentionDays: z.number().int().min(1).max(365)
})

export type ReplaySettings = z.infer<typeof replaySettingsSchema>

const DEFAULTS: ReplaySettings = { keepContent: false, retentionDays: 30 }
export const DAY_MS = 24 * 60 * 60_000

/** Off unless the owner turned it on for this project; a setting it can't read counts as off. */
export function readReplaySettings(store: PipelinesDb, projectKey: string): ReplaySettings {
  const row = store.db
    .prepare('SELECT value_json FROM settings WHERE project_key = ? AND key = ?')
    .get(projectKey, SETTING_KEY)
  if (typeof row?.value_json !== 'string') {
    return DEFAULTS
  }
  try {
    return replaySettingsSchema.parse(JSON.parse(row.value_json))
  } catch {
    return DEFAULTS
  }
}

/** Also moves the expiry of content already kept, so a shorter period applies to it at once. */
export function saveReplaySettings(
  store: PipelinesDb,
  projectKey: string,
  settings: ReplaySettings,
  nowMs: number
): ReplaySettings {
  return store.transaction(() => {
    store.db
      .prepare(
        `INSERT INTO settings(project_key, key, value_json, updated_at) VALUES(?, ?, ?, ?)
         ON CONFLICT(project_key, key) DO UPDATE SET
           value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(projectKey, SETTING_KEY, JSON.stringify(settings), nowMs)
    store.db
      .prepare('UPDATE run_artifacts SET expires_at = created_at + ? WHERE project_key = ?')
      .run(settings.retentionDays * DAY_MS, projectKey)
    return settings
  })
}
