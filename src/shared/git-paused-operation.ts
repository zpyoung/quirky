import type { GitConflictOperation } from './git-status-types'

export type GitPausedOperationKind = Exclude<GitConflictOperation, 'unknown'>

export type GitPausedOperation = { kind: GitPausedOperationKind; runId: string }

export type GitPausedOperationAction =
  | { action: 'continue' | 'abort'; operation: GitPausedOperation }
  | { action: 'keep-file' | 'accept-deletion'; operation: GitPausedOperation | null; path: string }
