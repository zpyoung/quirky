import {
  GIT_PAUSED_OPERATION_ERRORS as errors,
  type GitPausedOperation,
  type GitPausedOperationAction,
  type GitPausedOperationOutcome,
  type GitPausedOperationKind
} from '../../../../../../shared/git-paused-operation'
import type { GitConflictOperation } from '../../../../../../shared/git-status-types'
import { GIT_WRITE_RPC_TIMEOUT_MS } from '../../../../../../shared/git-write-rpc-timeout'
import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../../../../shared/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '@/runtime/runtime-worktree-selector'

export async function readPausedOperation(
  target: RuntimeClientTarget,
  worktreeId: string
): Promise<GitPausedOperation | null> {
  return callRuntimeRpc(target, 'git.pausedOperation', {
    worktree: toRuntimeWorktreeSelector(worktreeId)
  })
}

export async function updatePausedOperation(
  target: RuntimeClientTarget,
  worktreeId: string,
  request: GitPausedOperationAction
): Promise<GitPausedOperationOutcome | void> {
  return callRuntimeRpc<GitPausedOperationOutcome | void>(
    target,
    'git.updatePausedOperation',
    { worktree: toRuntimeWorktreeSelector(worktreeId), ...request },
    { timeoutMs: GIT_WRITE_RPC_TIMEOUT_MS }
  )
}

function methodNotFound(error: unknown): boolean {
  return error instanceof RuntimeRpcCallError && error.code === 'method_not_found'
}

export async function confirmAndAbortPausedOperation(
  target: RuntimeClientTarget,
  worktreeId: string,
  kind: GitPausedOperationKind,
  confirm: (legacy: boolean) => Promise<boolean>
): Promise<GitPausedOperationOutcome | void> {
  const params = { worktree: toRuntimeWorktreeSelector(worktreeId) }
  const legacyMethod =
    kind === 'merge' ? 'git.abortMerge' : kind === 'rebase' ? 'git.abortRebase' : null
  let operation: GitPausedOperation | null
  try {
    operation = await readPausedOperation(target, worktreeId)
    if (operation?.kind !== kind) {
      throw new Error(errors.changed)
    }
  } catch (error) {
    if (!legacyMethod || !methodNotFound(error)) {
      throw error
    }
    operation = null
    const before = await callRuntimeRpc<GitConflictOperation>(
      target,
      'git.conflictOperation',
      params
    )
    if (before !== kind) {
      throw new Error(errors.changed)
    }
  }
  if (operation) {
    if (!(await confirm(false))) {
      return
    }
    try {
      return await updatePausedOperation(target, worktreeId, {
        action: 'abort',
        operation,
        reportOutcome: true
      })
    } catch (error) {
      if (!legacyMethod || !methodNotFound(error)) {
        throw error
      }
    }
  }
  if (!legacyMethod) {
    throw new Error(errors.changed)
  }
  if (!(await confirm(true))) {
    return
  }
  if (operation) {
    const latest = await readPausedOperation(target, worktreeId)
    if (latest?.kind !== kind || latest.runId !== operation.runId) {
      throw new Error(errors.changed)
    }
  } else if (
    (await callRuntimeRpc<GitConflictOperation>(target, 'git.conflictOperation', params)) !== kind
  ) {
    throw new Error(errors.changed)
  }
  await callRuntimeRpc(target, legacyMethod, params, { timeoutMs: 30_000 })
}

export function pausedOperationErrorMessage(error: unknown): string {
  if (methodNotFound(error)) {
    return translate(
      'scmPaused.unsupportedHost',
      'This host does not support this action. Use Git in the workspace terminal.'
    )
  }
  const message = error instanceof Error ? error.message : String(error)
  switch (message) {
    case errors.changed:
      return translate(
        'scmPaused.operationChanged',
        'The Git operation changed. Review its current state before trying again.'
      )
    case errors.unresolved:
      return translate(
        'scmPaused.unresolved',
        'Resolve and stage the remaining conflicts before continuing.'
      )
    case errors.notDeleteModify:
      return translate(
        'scmPaused.notDeleteModify',
        'This file no longer has a delete/modify conflict.'
      )
    case errors.edited:
      return translate(
        'scmPaused.edited',
        'The working file differs from the modified version in Git. Keep the file or resolve it in the terminal.'
      )
    case errors.replaced:
      return translate(
        'scmPaused.replaced',
        'The conflicted path has been replaced. Resolve it directly in Git.'
      )
    case errors.multiplePaths:
      return translate('scmPaused.multiplePaths', 'Only a single conflicted file can be resolved.')
    case errors.submodule:
      return translate('scmPaused.submodule', 'Resolve submodule conflicts directly in Git.')
    default:
      return message
  }
}
