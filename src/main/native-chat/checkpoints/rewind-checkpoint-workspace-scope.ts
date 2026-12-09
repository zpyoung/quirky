import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { resolveLocalGitTopLevel } from './git-checkpoint-repo-probe'

export const ACTIVE_RESTORE_WAIT_TIMEOUT_MS = 30_000
export const ACTIVE_RESTORE_SCOPE_TIMEOUT_MS = 5_000
export const WORKSPACE_RESTORE_WAIT_TIMEOUT_MESSAGE =
  'Cannot send while a file rewind is still updating this workspace. Wait for the rewind to finish and try again.'

export class WorkspaceRestoreWaitTimeoutError extends Error {
  constructor(message = WORKSPACE_RESTORE_WAIT_TIMEOUT_MESSAGE) {
    super(message)
    this.name = 'WorkspaceRestoreWaitTimeoutError'
  }
}

export function isWorkspaceRestoreWaitTimeoutError(
  error: unknown
): error is WorkspaceRestoreWaitTimeoutError {
  return error instanceof WorkspaceRestoreWaitTimeoutError
}

export type WorkspaceScope = {
  cwd: string
  root: string
}

function pathContains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return (
    relative === '' ||
    (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
  )
}

function pathsOverlap(a: string, b: string): boolean {
  return pathContains(a, b) || pathContains(b, a)
}

/** Resolve canonical workspace path and worktree top-level for overlap checks across symlinks and subdirs. */
export async function resolveWorkspaceScope(
  cwd: string,
  options?: { signal?: AbortSignal }
): Promise<WorkspaceScope> {
  const fallbackCwd = path.resolve(cwd)
  if (options?.signal?.aborted) {
    return { cwd: fallbackCwd, root: fallbackCwd }
  }
  const canonicalCwd = await realpath(cwd).catch(() => fallbackCwd)
  if (options?.signal?.aborted) {
    return { cwd: canonicalCwd, root: canonicalCwd }
  }
  const topLevel = await resolveLocalGitTopLevel(canonicalCwd, options?.signal)
  if (options?.signal?.aborted) {
    return { cwd: canonicalCwd, root: topLevel ?? canonicalCwd }
  }
  const canonicalRoot = topLevel ? await realpath(topLevel).catch(() => topLevel) : canonicalCwd
  return { cwd: canonicalCwd, root: canonicalRoot }
}

export function workspaceScopesOverlap(a: WorkspaceScope, b: WorkspaceScope): boolean {
  return pathsOverlap(a.root, b.root) || pathsOverlap(a.cwd, b.cwd)
}

export function createRestoreFenceDeadline(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void; timedOut: () => boolean } {
  const controller = new AbortController()
  let expired = false
  if (callerSignal?.aborted) {
    controller.abort(callerSignal.reason)
    return { signal: controller.signal, timedOut: () => false, cleanup: () => {} }
  }
  const timer = setTimeout(() => {
    if (!controller.signal.aborted) {
      expired = true
      controller.abort(new WorkspaceRestoreWaitTimeoutError())
    }
  }, timeoutMs)
  const onCallerAbort = () => {
    clearTimeout(timer)
    controller.abort(callerSignal?.reason)
  }
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true })
  return {
    signal: controller.signal,
    timedOut: () => expired,
    cleanup: () => {
      clearTimeout(timer)
      callerSignal?.removeEventListener('abort', onCallerAbort)
    }
  }
}
