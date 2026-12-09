import { createHash } from 'node:crypto'
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../shared/execution-host'
import type { Repo } from '../shared/repo-types'
import type { ArchiveHookOverride } from '../shared/worktree/archive-hook-removal-gate'
import { getEffectiveHooks, runHook } from './hooks'
import { gateWorktreeRemovalOnArchiveHook } from './worktree-archive-hook-gate'

export async function runApprovedFolderArchiveHook(
  repo: Repo,
  approvedHash: string | undefined,
  allowFailure: boolean
): Promise<ArchiveHookOverride | undefined> {
  // Older clients only send a boolean, which did not authorize execution in the shared folder.
  if (!approvedHash) {
    return undefined
  }
  if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
    throw new Error('The folder archive script must run on the folder’s own host.')
  }
  const archive = getEffectiveHooks(repo)?.scripts.archive
  if (!archive || createHash('sha256').update(archive.trim()).digest('hex') !== approvedHash) {
    throw new Error('The folder archive script changed. Review it before trying again.')
  }
  // Pin the command checked above; do not execute a second read of the shared YAML.
  const result = await runHook('archive', repo.path, {
    ...repo,
    hookSettings: {
      mode: 'override',
      commandSourcePolicy: 'local-only',
      scripts: { setup: '', archive }
    }
  })
  return gateWorktreeRemovalOnArchiveHook({ worktreePath: repo.path, result, allowFailure })
}
