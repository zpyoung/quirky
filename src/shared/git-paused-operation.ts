import type { GitConflictOperation } from './git-status-types'

export type GitPausedOperationKind = Exclude<
  GitConflictOperation,
  'unknown' | 'bisect' | 'sequencer'
>

export const GIT_PAUSED_OPERATION_ERRORS = {
  changed: 'The Git operation changed. Review its current state before trying again.',
  unresolved: 'Resolve and stage the remaining conflicts before continuing.',
  notDeleteModify: 'This file no longer has a delete/modify conflict.',
  edited:
    'The working file differs from the modified version in Git. Keep the file or resolve it in the terminal.',
  replaced: 'The conflicted path has been replaced. Resolve it directly in Git.',
  multiplePaths: 'Only a single conflicted file can be resolved.',
  submodule: 'Resolve submodule conflicts directly in Git.'
} as const

export type GitPausedOperation = { kind: GitPausedOperationKind; runId: string }

export type GitPausedOperationAction =
  | { action: 'continue' | 'abort'; operation: GitPausedOperation }
  | { action: 'keep-file' | 'accept-deletion'; operation: GitPausedOperation | null; path: string }
