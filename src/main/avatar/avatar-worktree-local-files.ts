import { z } from 'zod'
import { AvatarWorktreeLocalFiles } from '../../shared/avatar/avatar-worktree-removal'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { AvatarRpcPort } from './avatar-rpc-port'

const SCAN = z.looseObject({ candidates: z.array(z.unknown()) })
const NOTES = z.looseObject({
  worktreeId: z.string(),
  localContext: z.looseObject({ diffCommentCount: z.number().int().nonnegative() })
})

/** Counts saved review notes on the owning host, including folder workspaces. */
export async function readAvatarWorktreeReviewNotes(
  rpc: AvatarRpcPort,
  hostId: string,
  worktreeId: string
): Promise<number | null> {
  try {
    const scan = SCAN.parse(
      await rpc.call(hostId, 'workspaceCleanup.scan', {
        worktreeIds: [worktreeId],
        includeAllWorkspaces: true
      })
    )
    const matches = scan.candidates.flatMap((value) => {
      const row = NOTES.safeParse(value)
      return row.success && row.data.worktreeId === worktreeId ? [row.data] : []
    })
    return matches.length === 1 ? matches[0].localContext.diffCommentCount : null
  } catch {
    return null
  }
}

const FILES = z.looseObject({
  worktreeId: z.string(),
  executionHostId: z.literal(LOCAL_EXECUTION_HOST_ID),
  blockers: z.array(z.string()).optional(),
  git: z.looseObject({ atRiskLocalFiles: AvatarWorktreeLocalFiles.nullish() })
})

/** Reads ignored-file loss on the owning host, never guessing when that host cannot check. */
export async function readAvatarWorktreeLocalFiles(
  rpc: AvatarRpcPort,
  hostId: string,
  worktreeId: string
): Promise<z.infer<typeof AvatarWorktreeLocalFiles> | 'folder-workspace' | null> {
  try {
    const scan = SCAN.parse(
      await rpc.call(hostId, 'workspaceCleanup.scan', {
        worktreeIds: [worktreeId],
        includeAllWorkspaces: true
      })
    )
    const matches = scan.candidates.flatMap((value) => {
      const row = FILES.safeParse(value)
      return row.success && row.data.worktreeId === worktreeId ? [row.data] : []
    })
    const row = matches.length === 1 ? matches[0] : undefined
    if (row?.blockers?.includes('folder-repo')) {
      return 'folder-workspace'
    }
    return row?.git.atRiskLocalFiles ?? null
  } catch {
    return null
  }
}
