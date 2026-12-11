import { z } from 'zod'
import {
  GIT_PAUSED_OPERATION_ERRORS,
  type GitPausedOperationAction,
  type GitPausedOperation
} from '../../../src/shared/git-paused-operation'
import type { MobileGitStatusResult } from './mobile-git-status'

type PathAction = Extract<GitPausedOperationAction, { path: string }>['action']
export type MobilePausedAction =
  | { action: 'continue' }
  | { action: 'abort'; operation: GitPausedOperation }
  | { action: PathAction; path: string; operation?: GitPausedOperation | null }

const pausedOperationSchema = z
  .object({
    kind: z.enum(['merge', 'rebase', 'cherry-pick', 'revert']),
    runId: z.string().regex(/^[a-f0-9]{64}$/)
  })
  .nullable()

type Send = (method: string, params?: Record<string, unknown>) => Promise<unknown>

export async function readMobilePausedOperation(
  send: Send,
  status: MobileGitStatusResult | null
): Promise<GitPausedOperation | null> {
  const operation = pausedOperationSchema.parse(await send('git.pausedOperation'))
  if ((operation?.kind ?? 'unknown') !== (status?.conflictOperation ?? 'unknown')) {
    throw new Error(GIT_PAUSED_OPERATION_ERRORS.changed)
  }
  return operation
}

export async function runMobilePausedOperation(
  send: Send,
  status: MobileGitStatusResult | null,
  request: MobilePausedAction
): Promise<void> {
  const operation =
    'operation' in request && request.operation !== undefined
      ? request.operation
      : await readMobilePausedOperation(send, status)
  if (!('path' in request) && !operation) {
    throw new Error(GIT_PAUSED_OPERATION_ERRORS.changed)
  }
  await send('git.updatePausedOperation', { ...request, operation })
}
