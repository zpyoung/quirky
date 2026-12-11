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
  submodule: 'Resolve submodule conflicts directly in Git.',
  notUnmerged: 'This file no longer has an unresolved conflict.',
  missing: 'The working file is missing. Restore it before marking it resolved.',
  markers: 'Remove the remaining conflict markers before marking this file resolved.'
} as const

export type GitPausedOperation = { kind: GitPausedOperationKind; runId: string }

type RebaseReceipt = GitPausedOperation & { kind: 'rebase' }
export type GitPausedOperationOutcome =
  | { kind: 'empty-replay'; operation: RebaseReceipt; replayOid: string }
  | { kind: 'autostash-conflict' }

export type GitPausedOperationAction =
  | { action: 'continue' | 'abort'; operation: GitPausedOperation; reportOutcome?: boolean }
  | {
      action: 'skip-empty-rebase'
      operation: RebaseReceipt
      replayOid: string
      reportOutcome?: boolean
    }
  | {
      action: 'keep-file' | 'accept-deletion' | 'mark-resolved'
      operation: GitPausedOperation | null
      path: string
    }
