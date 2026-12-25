import { join } from 'node:path'
import { z } from 'zod'
import { isOperationOf, operationFile } from './plugin-operation-file'

/** Written before the create starts; `workspaceId` and `path` follow once it exists. */
const worktreeRow = z.strictObject({
  repoId: z.string(),
  branch: z.string(),
  created: z.strictObject({ workspaceId: z.string(), path: z.string() }).optional()
})

const originRow = z.strictObject({
  bare: z.boolean(),
  /** Chosen before the create, so it tells this worktree from any other on the same path and branch. */
  instanceId: z.string()
})

export type PluginWorktreeRecords = ReturnType<typeof pluginWorktreeRecords>

/** Which plugin operation made which worktree. */
export function pluginWorktreeRecords(profileDirectory: string) {
  const worktrees = operationFile(join(profileDirectory, 'plugin-worktrees.json'), worktreeRow)
  // Why a second file: an older Quirky refuses to read rows with fields it doesn't know.
  const origins = operationFile(join(profileDirectory, 'plugin-worktree-origins.json'), originRow)
  return {
    worktrees,
    origins,
    /** The record of the worktree that now has this id, if this plugin made it. */
    async madeBy(
      pluginKey: string,
      projectKey: string,
      worktreeId: string,
      instanceId: string | undefined
    ) {
      for (const [key, { repoId, branch, created }] of await worktrees.entries()) {
        if (created?.workspaceId !== worktreeId || !isOperationOf(key, pluginKey, projectKey)) {
          continue
        }
        if (instanceId && (await origins.get(key))?.instanceId === instanceId) {
          return { repoId, branch, path: created.path }
        }
      }
      return null
    }
  }
}
