import { z } from 'zod'
import { salvagingArray } from '../../../src/shared/zod-salvage'

export const WORKSPACE_SNAPSHOT_KEY = 'workspaces-v1'
export const WORKSPACE_REPOS_KEY = 'workspace-repos-v1'
export const WORKSPACE_VIEW_KEY = 'workspace-view-v1'

export const storedWorkspaceRows = salvagingArray(
  z.looseObject({
    worktreeId: z.string().min(1),
    repoId: z.string(),
    displayName: z.string(),
    repo: z.string().catch(''),
    branch: z.string().catch(''),
    path: z.string().catch(''),
    liveTerminalCount: z.number().catch(0),
    hasAttachedPty: z.boolean().catch(false),
    unread: z.boolean().catch(false),
    isPinned: z.boolean().catch(false),
    linkedPR: z
      .looseObject({ number: z.number(), state: z.string().catch('unknown') })
      .nullable()
      .catch(null)
  })
)
