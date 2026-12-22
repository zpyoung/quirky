import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { getQuirkyProfileDirectory } from '../../../src/main/quirky-profiles/profile-storage-paths'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../../src/shared/quirky-profiles'

/** Leaves the retired tracker's own files in a profile, as an upgrade from an older release finds them. */
export async function prepareLegacyTracker(
  directory: string,
  projectKey: string,
  version: 1 | 2
): Promise<void> {
  const profile = getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, directory)
  await mkdir(join(profile, 'issues'), { recursive: true })
  const written = await runProcess({
    program: process.execPath,
    cwd: resolve('plugins/issues'),
    env: process.env,
    timeoutMs: 30000,
    args: [
      '--input-type=module',
      '-e',
      `
        import {DatabaseSync} from 'node:sqlite'
        import {readFileSync} from 'node:fs'
        import {join} from 'node:path'
        const [profile,key,version,schemaV2]=process.argv.slice(1)
        const db=new DatabaseSync(join(profile,'issues','issues.db'))
        db.exec(readFileSync('src/import/v1.sql','utf8'))
        db.exec("PRAGMA user_version=1; UPDATE meta SET value='23' WHERE key='revision'")
        db.prepare("INSERT INTO projects(project_key,prefix) VALUES(?,'ARC')").run(key)
        const now=Date.now()
        const human=JSON.stringify({kind:'human'})
        db.prepare("INSERT INTO issues VALUES ('archive-uid',?,41,'task','Review the archive','Check the migration','todo',NULL,'medium',NULL,?,NULL,7,?,?,?)").run(key,human,now-2,now,now)
        db.prepare("INSERT INTO activity VALUES ('archive-comment','archive-uid',?,?,'comment','Recorded before import',NULL,NULL)").run(now,human)
        if(version==='2'){
          db.exec(readFileSync(schemaV2,'utf8'))
          db.exec('PRAGMA user_version=2')
        }
        db.close()
      `,
      profile,
      projectKey,
      String(version),
      resolve('tests/e2e/helpers/legacy-tracker-v2.sql')
    ]
  })
  if (written.code !== 0) {
    throw new Error(written.stderr)
  }
}
