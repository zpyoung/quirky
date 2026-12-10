import { z } from 'zod'
import {
  GIT_PAUSED_OPERATION_ERRORS,
  type GitPausedOperationAction
} from '../../../src/shared/git-paused-operation'
import type { MobileGitStatusResult } from './mobile-git-status'

type PathAction = Extract<GitPausedOperationAction, { path: string }>['action']
export type MobilePausedAction = { action: 'continue' } | { action: PathAction; path: string }

const pausedOperationSchema = z
  .object({
    kind: z.enum(['merge', 'rebase', 'cherry-pick', 'revert']),
    runId: z.string().regex(/^[a-f0-9]{64}$/)
  })
  .nullable()

export async function runMobilePausedOperation(
  send: (method: string, params?: Record<string, unknown>) => Promise<unknown>,
  status: MobileGitStatusResult | null,
  request: MobilePausedAction
): Promise<void> {
  const operation = pausedOperationSchema.parse(await send('git.pausedOperation'))
  if ((operation?.kind ?? 'unknown') !== (status?.conflictOperation ?? 'unknown')) {
    throw new Error(GIT_PAUSED_OPERATION_ERRORS.changed)
  }
  if (request.action === 'continue' && !operation) {
    throw new Error(GIT_PAUSED_OPERATION_ERRORS.changed)
  }
  await send('git.updatePausedOperation', { ...request, operation })
}
