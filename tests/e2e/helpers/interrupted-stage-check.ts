import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { profileDataDirectory } from '../../../src/main/plugins/plugin-project-scopes'
import { getQuirkyProfileDirectory } from '../../../src/main/quirky-profiles/profile-storage-paths'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../../src/shared/quirky-profiles'

export function pipelinesDataDirectory(userDataDir: string): string {
  const profile = getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, userDataDir)
  return profileDataDirectory(profile, 'quirky.pipelines')
}

/** Leaves a stage as a host that quit during its check does: the check began and saved no result. */
export function interruptStageCheck(dataDirectory: string, runId: string, stageId: string): void {
  const db = new DatabaseSync(join(dataDirectory, 'pipelines.db'))
  try {
    const { changes } = db
      .prepare(
        `UPDATE runs SET revision = revision + 1,
           state_json = json_set(state_json, '$.stages."' || ? || '".status', 'checking-gate')
         WHERE run_id = ? AND current_stage_id = ?`
      )
      .run(stageId, runId, stageId)
    if (changes !== 1) {
      throw new Error(`No run is at ${stageId}`)
    }
  } finally {
    db.close()
  }
}
