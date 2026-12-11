import type { GitCommitCompareResult, GitDiffResult } from './git-diff-compare-types'
import type { GitBlameResult } from './git-blame-types'
import type { GitHistoryItem, GitHistoryItemRef } from './git-history-types'
import type { GitPausedOperation, GitPausedOperationAction } from './git-paused-operation'
import type { GitStatusResult } from './git-status-types'

export type GitGraphPage = {
  items: GitHistoryItem[]
  refs?: GitHistoryItemRef[]
  currentRef?: GitHistoryItemRef
  nextCursor: string | null
  truncated?: boolean
}

export type GitScmTarget =
  | { worktree: string }
  | { folderWorkspaceId: string; repositoryPath?: string }

export type GitScmHead = { ref: string | null; oid: string | null }

export type GitGraphCommitAction = 'detach' | 'cherry-pick' | 'revert'
export type GitScmRead =
  | { kind: 'graph'; ref?: string; cursor?: string }
  | { kind: 'details'; commit: string }
  | { kind: 'branches' }
  | { kind: 'status' }
  | { kind: 'file-diff'; filePath: string; oldPath?: string; staged: boolean }
  | { kind: 'repositories' }
  | { kind: 'paused-operation' }
  | { kind: 'blame-file'; filePath: string; knownHeadOid?: string }
  | {
      kind: 'commit-diff'
      commit: string
      parent?: string | null
      filePath: string
      oldPath?: string
    }

export type GitScmMutation =
  | {
      kind: 'commit-action'
      commit: string
      action: GitGraphCommitAction
      expectedHead: GitScmHead
    }
  | {
      kind: 'switch'
      branch: string
      mode: 'local' | 'remote' | 'create'
      expectedHead: GitScmHead
    }
  | { kind: 'stage'; filePath: string }
  | { kind: 'unstage'; filePath: string }
  | { kind: 'commit'; message: string }

export type GitScmOperation = GitScmRead | GitScmMutation

export type GitFolderScmMutation =
  | Exclude<GitScmMutation, { kind: 'commit-action' }>
  | { kind: 'paused-operation'; request: GitPausedOperationAction }

export type GitScmReply =
  | { kind: 'graph'; page: GitGraphPage }
  | { kind: 'details'; compare: GitCommitCompareResult; message: string }
  | { kind: 'repositories'; paths: string[] }
  | { kind: 'blame-file'; blame: GitBlameResult; repositoryPath?: string }
  | {
      kind: 'branches'
      current: string | null
      /** Older hosts list branches but cannot fence a switch against the listed HEAD. */
      head?: GitScmHead
      local: string[]
      remote: string[]
    }
  | { kind: 'status'; status: GitStatusResult }
  | { kind: 'paused-operation'; operation: GitPausedOperation | null }
  | { kind: 'file-diff'; diff: GitDiffResult }
  | { kind: 'done' }
