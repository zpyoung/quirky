import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import {
  findPendingLinkedWorkItemCreationId,
  type WorktreeCreationRequest
} from './pending-worktree-creation'
import {
  beginBackgroundWorktreePreparation,
  continueBackgroundWorktreeCreation,
  runBackgroundWorktreeCreation
} from './worktree-creation-flow'

export type ComposerCreateHandoff = {
  isCancelled: () => boolean
  start: (request: WorktreeCreationRequest) => boolean
  fail: (message: string) => boolean
  dispose: () => void
}

export function scheduleComposerCreateHandoff({
  request,
  close,
  isCancelled,
  reopen
}: {
  request: WorktreeCreationRequest
  close?: () => void
  isCancelled: () => boolean
  reopen: () => void
}): ComposerCreateHandoff {
  let staged: string | undefined
  let ended = false
  let deadline: ReturnType<typeof setTimeout> | undefined
  const finish = () => {
    ended = true
    clearTimeout(timer)
    clearTimeout(deadline)
  }
  const fail = (message: string): boolean => {
    if (!staged) {
      return false
    }
    if (!ended) {
      finish()
      const store = useAppStore.getState()
      if (store.pendingWorktreeCreations[staged]) {
        store.removePendingWorktreeCreation(staged)
        toast.error(message, {
          action: {
            label: translate('auto.store.slices.worktrees.reopenCreateComposer', 'Reopen'),
            onClick: reopen
          }
        })
      }
    }
    return true
  }
  const timer = setTimeout(() => {
    if (!close || isCancelled()) {
      return
    }
    staged = beginBackgroundWorktreePreparation(request)
    close()
    deadline = setTimeout(
      () =>
        fail(
          translate(
            'auto.store.slices.worktrees.createPreparationTimedOut',
            'Worktree preparation timed out.'
          )
        ),
      5 * 60_000
    )
  }, 1500)
  return {
    isCancelled: () => ended || (!staged && isCancelled()),
    start: (finalRequest: WorktreeCreationRequest): boolean => {
      if (ended) {
        return true
      }
      finish()
      if (!staged) {
        runBackgroundWorktreeCreation(finalRequest)
        return false
      }
      const store = useAppStore.getState()
      if (!store.pendingWorktreeCreations[staged]) {
        return true
      }
      const others = { ...store.pendingWorktreeCreations }
      delete others[staged]
      const duplicate = findPendingLinkedWorkItemCreationId(others, finalRequest)
      if (duplicate) {
        store.removePendingWorktreeCreation(staged)
        store.setActivePendingWorktreeCreation(duplicate)
        return true
      }
      continueBackgroundWorktreeCreation(staged, finalRequest, { revealCreationSurface: false })
      return true
    },
    fail,
    dispose: () => {
      fail(
        translate(
          'auto.store.slices.worktrees.createPreparationNeedsInput',
          'Worktree preparation needs more input.'
        )
      )
      finish()
    }
  }
}
