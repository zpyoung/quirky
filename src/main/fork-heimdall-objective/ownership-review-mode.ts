import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { ObjectiveWorkspacePathSchema } from '../../shared/fork-heimdall-objective/contract-types'
import {
  OwnershipReviewModeSchema,
  type OwnershipReviewMode
} from '../../shared/fork-heimdall-objective/ownership-review-types'
import type { WatcherEnrollment } from '../../shared/fork-heimdall/watcher-types'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import { getErrorCode } from '../git/worktree-operation-options'

export const DEFAULT_OWNERSHIP_MAP_PATH = 'src/packages/plugin-sdk/ownership-map.json'

const OwnershipReviewFileSchema = z
  .object({
    mode: OwnershipReviewModeSchema,
    /** By repository or folder ID. A project can opt in, opt out or keep its map somewhere else. */
    projects: z
      .record(
        z.string().min(1),
        z
          .object({
            mode: OwnershipReviewModeSchema.optional(),
            map: ObjectiveWorkspacePathSchema.optional()
          })
          .strict()
      )
      .optional()
  })
  .strict()

export type OwnershipReviewSettings = {
  mode: OwnershipReviewMode
  mapPath: string
  problem: string | null
}

export function ownershipReviewPath(databasePath: string): string {
  return join(dirname(databasePath), 'ownership-review.json')
}

function memberKeyOf({
  worktreeId,
  repoId
}: Pick<WatcherEnrollment, 'worktreeId' | 'repoId'>): string {
  const key = worktreeId ? parseWorkspaceKey(worktreeId) : null
  return key?.type === 'folder' ? key.folderWorkspaceId : repoId
}

/** Read on every snapshot, so editing or deleting the file takes effect on the next tick. */
export function readOwnershipReviewSettings(
  databasePath: string,
  enrollment: Pick<WatcherEnrollment, 'worktreeId' | 'repoId'>
): OwnershipReviewSettings {
  const off = { mode: 'off', mapPath: DEFAULT_OWNERSHIP_MAP_PATH, problem: null } as const
  if (databasePath === ':memory:') {
    return off
  }
  const memberKey = memberKeyOf(enrollment)
  try {
    const file = OwnershipReviewFileSchema.parse(
      JSON.parse(readFileSync(ownershipReviewPath(databasePath), 'utf8'))
    )
    const project = Object.hasOwn(file.projects ?? {}, memberKey)
      ? file.projects?.[memberKey]
      : undefined
    return {
      mode: project?.mode ?? file.mode,
      mapPath: project?.map ?? DEFAULT_OWNERSHIP_MAP_PATH,
      problem: null
    }
  } catch (error) {
    return getErrorCode(error) === 'ENOENT'
      ? off
      : {
          ...off,
          problem:
            'ownership-review.json is unreadable; expected {"mode":"off"|"advisory"|"enforce","projects"?:{"<id>":{"mode"?,"map"?}}}'
        }
  }
}
