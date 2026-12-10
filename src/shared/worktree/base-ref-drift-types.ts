export type LocalBaseRefRefreshResult = {
  status: 'updated' | 'skipped_dirty_worktree' | 'skipped_not_fast_forward' | 'skipped_error'
  baseRef: string
  localBranch: string
  ownerWorktreePath?: string
  shallowHistory?: true
  localOnly?: LocalBaseOnlyCommits
}

export type LocalBaseOnlyCommits = {
  ahead: number
  localOid: string
  remoteOid: string
  remoteTrackingRef: string
}

export type LocalBaseBranchSyncAction =
  | {
      kind: 'sync'
      operationId: string
      snapshot: Omit<LocalBaseOnlyCommits, 'ahead'> & { localBranch: string }
    }
  | { kind: 'undo' | 'status'; operationId: string }

export type LocalBaseBranchSyncResult =
  | { status: 'synced' | 'restored'; backupBranch: string }
  | { status: 'running' }
  | {
      status: 'failed'
      reason: 'unknown' | 'busy' | 'unverifiable' | 'not_eligible' | 'checked_out' | 'changed'
    }
  | { status: 'uncertain'; backupBranch?: string }

export type LocalBaseRefUpdateSuggestion = {
  baseRef: string
  localBranch: string
  behind: number
}

export type WorktreeBaseStatusKind = 'checking' | 'current' | 'drift' | 'base_changed' | 'unknown'

export type WorktreeBaseStatusEvent = {
  repoId: string
  worktreeId: string
  status: WorktreeBaseStatusKind
  base: string
  /** Configured remote name parsed from `base` (longest-prefix match). Absent
   *  when classification skipped optimistic reconcile (e.g. legacy fallback). */
  remote?: string
  behind?: number
  recentSubjects?: string[]
}

export type WorktreeRemoteBranchConflictEvent = {
  repoId: string
  worktreeId: string
  remote: string
  branchName: string
}
