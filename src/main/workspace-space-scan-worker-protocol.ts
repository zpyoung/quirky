import type { Repo } from '../shared/repo-types'
import type { Worktree } from '../shared/worktree/types'
import type { WorkspaceSpaceWorktree } from '../shared/workspace-space-types'
import type { ReclaimableWorkspaceTarget } from './workspace-reclaimable-bytes'

export type WorkspaceSpaceScanWorkerRequest =
  | { id: number; repo: Repo; worktree: Worktree; scannedAt: number; duOutput: string | null }
  | {
      id: number
      kind: 'reclaimable'
      target: ReclaimableWorkspaceTarget
      budgetMs: number
    }

export type WorkspaceSpaceScanWorkerResponse =
  | { id: number; ok: true; row: WorkspaceSpaceWorktree }
  | { id: number; ok: true; bytes: number | null }
  | { id: number; ok: false; error: string }
