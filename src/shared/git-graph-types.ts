import type { GitCommitCompareResult, GitDiffResult } from './git-diff-compare-types'
import type { GitBlameResult } from './git-blame-types'
import type { GitHistoryItem, GitHistoryItemRef } from './git-history-types'
import type { GitStatusResult } from './git-status-types'

export type GitGraphPage = {
  items: GitHistoryItem[]
  refs?: GitHistoryItemRef[]
  currentRef?: GitHistoryItemRef
  nextCursor: string | null
}

export type GitScmTarget =
  | { worktree: string }
  | { folderWorkspaceId: string; repositoryPath?: string }

export type GitGraphCommitAction = 'detach' | 'cherry-pick' | 'revert'
export type GitScmOperation =
  | { kind: 'graph'; ref?: string; cursor?: string }
  | { kind: 'details'; commit: string }
  | { kind: 'commit-action'; commit: string; action: GitGraphCommitAction }
  | { kind: 'branches' }
  | { kind: 'switch'; branch: string; mode: 'local' | 'remote' | 'create' }
  | { kind: 'status' }
  | { kind: 'file-diff'; filePath: string; oldPath?: string; staged: boolean }
  | { kind: 'stage' | 'unstage'; filePath: string }
  | { kind: 'repositories' }
  | { kind: 'blame-file'; filePath: string; knownHeadOid?: string }
  | {
      kind: 'commit-diff'
      commit: string
      parent?: string | null
      filePath: string
      oldPath?: string
    }
  | { kind: 'commit'; message: string }

export type GitScmReply =
  | { kind: 'graph'; page: GitGraphPage }
  | { kind: 'details'; compare: GitCommitCompareResult; message: string }
  | { kind: 'repositories'; paths: string[] }
  | { kind: 'blame-file'; blame: GitBlameResult }
  | { kind: 'branches'; current: string | null; local: string[]; remote: string[] }
  | { kind: 'status'; status: GitStatusResult }
  | { kind: 'file-diff'; diff: GitDiffResult }
  | { kind: 'done' }
