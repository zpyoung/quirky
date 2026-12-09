import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/confirmation-dialog-context'
import {
  notifyEditorExternalFileChange,
  requestEditorSaveQuiesce
} from '@/components/editor/editor-autosave'
import type { GitConflictOperation } from '../../../../../../shared/git-status-types'
import type { RuntimeClientTarget } from '../../../../../../shared/runtime-client-target'
import {
  pausedOperationErrorMessage,
  readPausedOperation,
  updatePausedOperation
} from './paused-operation-client'

export type ResolveDeleteModify = (path: string, action: 'keep-file' | 'accept-deletion') => void

const worktreesUpdating = new Set<string>()

export function usePausedOperation({
  target,
  worktreeId,
  worktreePath,
  operation,
  refreshStatus,
  refreshCompare,
  refreshHistory
}: {
  target: RuntimeClientTarget | null
  worktreeId: string | null
  worktreePath: string | null
  operation: GitConflictOperation
  refreshStatus: () => Promise<void>
  refreshCompare: () => Promise<void>
  refreshHistory: () => Promise<void>
}) {
  const confirm = useConfirmationDialog()
  const [busyWorktree, setBusyWorktree] = useState<string | null>(null)
  const run = useCallback(
    async (
      request:
        | { action: 'continue' | 'abort' }
        | { action: 'keep-file' | 'accept-deletion'; path: string }
    ): Promise<void> => {
      if (!target || !worktreeId || !worktreePath || worktreesUpdating.has(worktreeId)) {
        return
      }
      worktreesUpdating.add(worktreeId)
      setBusyWorktree(worktreeId)
      try {
        const live = await readPausedOperation(target, worktreeId)
        if ((live?.kind ?? 'unknown') !== operation) {
          throw new Error(
            'The Git operation changed. Review its current state before trying again.'
          )
        }
        if (!('path' in request)) {
          if (!live) {
            return
          }
          if (
            request.action === 'abort' &&
            !(await confirm({
              title: `Abort ${operation}?`,
              description: 'Aborting can discard conflict resolutions made during this operation.',
              confirmLabel: `Abort ${operation}`,
              confirmVariant: 'destructive'
            }))
          ) {
            return
          }
          await updatePausedOperation(target, worktreeId, { ...request, operation: live })
        } else {
          if (
            request.action === 'accept-deletion' &&
            !(await confirm({
              title: 'Accept deletion?',
              description: `This removes and stages the deletion of ${request.path}.`,
              confirmLabel: 'Accept deletion',
              confirmVariant: 'destructive'
            }))
          ) {
            return
          }
          const editorTarget = {
            worktreeId,
            worktreePath,
            relativePath: request.path,
            runtimeEnvironmentId: target.kind === 'environment' ? target.environmentId : null
          }
          const release = await requestEditorSaveQuiesce(editorTarget)
          try {
            await updatePausedOperation(target, worktreeId, { ...request, operation: live })
            notifyEditorExternalFileChange(editorTarget)
          } finally {
            release()
          }
        }
      } catch (error) {
        toast.error('Git action failed', { description: pausedOperationErrorMessage(error) })
      } finally {
        await Promise.allSettled([refreshStatus(), refreshCompare(), refreshHistory()])
        worktreesUpdating.delete(worktreeId)
        setBusyWorktree((current) => (current === worktreeId ? null : current))
      }
    },
    [
      confirm,
      operation,
      refreshCompare,
      refreshHistory,
      refreshStatus,
      target,
      worktreeId,
      worktreePath
    ]
  )
  const resolveDeleteModify = useCallback<ResolveDeleteModify>(
    (path, action) => {
      void run({ path, action })
    },
    [run]
  )

  return { run, resolveDeleteModify, busy: busyWorktree !== null && busyWorktree === worktreeId }
}
