import type { TierOverrides } from '../domain/model-families'
import type { PipelinesDb } from '../store/pipelines-db'

export function readTierOverrides(store: PipelinesDb, projectKey: string): TierOverrides {
  const row = store.db
    .prepare("SELECT value_json FROM settings WHERE project_key = ? AND key = 'tier_overrides'")
    .get(projectKey)
  if (typeof row?.value_json !== 'string') {
    return {}
  }
  try {
    return JSON.parse(row.value_json)
  } catch {
    return {}
  }
}

export function saveTierOverrides(
  store: PipelinesDb,
  projectKey: string,
  overrides: TierOverrides,
  updatedAt: number
): TierOverrides {
  store.transaction(() => {
    store.db
      .prepare(
        `INSERT INTO settings(project_key, key, value_json, updated_at)
         VALUES(?, 'tier_overrides', ?, ?)
         ON CONFLICT(project_key, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(projectKey, JSON.stringify(overrides), updatedAt)
  })
  return overrides
}
