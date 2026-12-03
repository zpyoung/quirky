import type { BigIntStats } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { SharedSkillEngineView } from '../../../shared/native-chat-shared-skills'
import { sharedSkillEntryPaths } from './shared-skill-catalog'

/** A file's identity on this host: the same value only for the same file on the same device. */
export function sharedSkillFileId(stats: Pick<BigIntStats, 'dev' | 'ino'>): string {
  return `${stats.dev}:${stats.ino}`
}

/** The identity of the file each SKILL.md path the view lists names now; a path that cannot be
 *  read is left out, so nothing can later be read through it. */
export async function sharedSkillFileIds(
  view: Pick<SharedSkillEngineView, 'entries'>
): Promise<Map<string, string>> {
  const paths = [...new Set(view.entries.flatMap(sharedSkillEntryPaths))]
  const ids = new Map<string, string>()
  await Promise.all(
    paths.map(async (path) => {
      const stats = await stat(path, { bigint: true }).catch(() => null)
      if (stats?.isFile()) {
        ids.set(path, sharedSkillFileId(stats))
      }
    })
  )
  return ids
}
