// Reads and fills the store of Project Resources from outside the app.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { profileDataDirectory } from '../../../src/main/plugins/plugin-project-scopes'
import { getQuirkyProfileDirectory } from '../../../src/main/quirky-profiles/profile-storage-paths'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../../src/shared/quirky-profiles'
import { resources } from './project-resources-profile'

export const storeDirectory = (userDataDir: string) =>
  profileDataDirectory(
    getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, userDataDir),
    resources
  )

/** Works on the store while the plugin may have it open too. */
export function inStore<R>(userDataDir: string, work: (db: DatabaseSync) => R): R {
  const db = new DatabaseSync(join(storeDirectory(userDataDir), 'project-resources.db'))
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    return work(db)
  } finally {
    db.close()
  }
}

/** How often a preset was opened, whatever became of its entries. */
export const presetRunCount = (userDataDir: string): number =>
  inStore(userDataDir, (db) =>
    Number(db.prepare('SELECT COUNT(*) AS runs FROM preset_runs').get()?.runs)
  )

export type PresetStep = { id: string; kind: string; required: boolean } & Record<string, unknown>
export const newStepId = () => `step_${randomUUID()}`

/** Leaves a preset that was made on a host whose window nobody can use. */
export function seedPreset(
  userDataDir: string,
  {
    projectKey,
    id,
    name,
    steps
  }: Record<'projectKey' | 'id' | 'name', string> & {
    steps: PresetStep[]
  }
) {
  const at = 1790000003000
  inStore(userDataDir, (db) =>
    db
      .prepare(
        `INSERT INTO presets
           (host_id, project_key, id, name, definition, revision, created_at, updated_at)
         VALUES ('local', ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(projectKey, id, name, JSON.stringify({ version: 1, steps }), at, at)
  )
}
