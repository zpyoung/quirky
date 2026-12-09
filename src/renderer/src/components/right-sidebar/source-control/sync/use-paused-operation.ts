import { useCallback, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import {
  notifyEditorExternalFileChange,
  requestEditorSaveQuiesce
} from '@/components/editor/editor-autosave'
import type { GitConflictOperation } from '../../../../../../shared/git-status-types'
import { GIT_PAUSED_OPERATION_ERRORS as errors } from '../../../../../../shared/git-paused-operation'
import type { RuntimeClientTarget } from '../../../../../../shared/runtime-client-target'
import {
  confirmAndAbortPausedOperation,
  pausedOperationErrorMessage,
  readPausedOperation,
  updatePausedOperation
} from './paused-operation-client'
import { pausedAbortConfirmation } from './paused-operation-copy'

export type ResolveDeleteModify = (path: string, action: 'keep-file' | 'accept-deletion') => void

const worktreesUpdating = new Set<string>()
const updateListeners = new Set<() => void>()

function subscribeToUpdates(listener: () => void): () => void {
  updateListeners.add(listener)
  return () => updateListeners.delete(listener)
}

function notifyUpdateListeners(): void {
  for (const listener of updateListeners) {
    listener()
  }
}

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
  const targetKey =
    target && worktreeId
      ? JSON.stringify([target.kind === 'environment' ? target.environmentId : null, worktreeId])
      : null
  const getBusy = useCallback(
    () => targetKey !== null && worktreesUpdating.has(targetKey),
    [targetKey]
  )
  const busy = useSyncExternalStore(subscribeToUpdates, getBusy, getBusy)
  const run = useCallback(
    async (
      request:
        | { action: 'continue' | 'abort' }
        | { action: 'keep-file' | 'accept-deletion'; path: string }
    ): Promise<void> => {
      if (
        !target ||
        !targetKey ||
        !worktreeId ||
        !worktreePath ||
        worktreesUpdating.has(targetKey)
      ) {
        return
      }
      worktreesUpdating.add(targetKey)
      notifyUpdateListeners()
      let refresh = false
      try {
        if (operation === 'bisect' || operation === 'sequencer') {
          return
        }
        if (request.action === 'abort') {
          if (operation !== 'unknown') {
            refresh = true
            await confirmAndAbortPausedOperation(target, worktreeId, operation, (legacy) =>
              confirm(pausedAbortConfirmation(operation, legacy))
            )
          }
          return
        }
        const live = await readPausedOperation(target, worktreeId)
        if ((live?.kind ?? 'unknown') !== operation) {
          refresh = true
          throw new Error(errors.changed)
        }
        if (!('path' in request)) {
          if (!live) {
            return
          }
          refresh = true
          await updatePausedOperation(target, worktreeId, { ...request, operation: live })
        } else {
          if (
            request.action === 'accept-deletion' &&
            !(await confirm({
              title: translate('scmPaused.acceptDeletionTitle', 'Accept deletion?'),
              description: translate(
                'scmPaused.acceptDeletionWarning',
                'This deletes {{path}}, stages the deletion, and discards the changes to that file.',
                { path: request.path }
              ),
              confirmLabel: translate('scmPaused.acceptDeletion', 'Accept deletion'),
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
            refresh = true
            await updatePausedOperation(target, worktreeId, { ...request, operation: live })
            notifyEditorExternalFileChange(editorTarget)
          } finally {
            release()
          }
        }
      } catch (error) {
        toast.error(translate('scmPaused.actionFailed', 'Git action failed'), {
          description: pausedOperationErrorMessage(error)
        })
      } finally {
        if (refresh) {
          await Promise.allSettled([refreshStatus(), refreshCompare(), refreshHistory()])
        }
        worktreesUpdating.delete(targetKey)
        notifyUpdateListeners()
      }
    },
    [
      confirm,
      operation,
      refreshCompare,
      refreshHistory,
      refreshStatus,
      target,
      targetKey,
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

  return { run, resolveDeleteModify, busy }
}
