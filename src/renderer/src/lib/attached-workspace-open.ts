import { toast } from 'sonner'
import { activateAndRevealWorkspace } from '@/lib/worktree-activation'
import type { Worktree } from '../../../shared/worktree/types'

/**
 * Opens the worktree or folder workspace already attached to a work item, or starts a new one.
 * Callers look `attached` up from the store at click time so a workspace created since the last
 * render is honoured instead of duplicated.
 */
export function openAttachedWorkspaceOrStart(args: {
  attached: Worktree | null
  start: () => void
  failureMessage: string
}): 'opened' | 'started' | 'failed' {
  const { attached } = args
  if (!attached) {
    args.start()
    return 'started'
  }
  const activation = activateAndRevealWorkspace(attached.id, {
    navigationIntent: 'user-open',
    ...(attached.hostId ? { executionHostId: attached.hostId } : {})
  })
  if (activation === false) {
    toast.error(args.failureMessage)
    return 'failed'
  }
  return 'opened'
}
