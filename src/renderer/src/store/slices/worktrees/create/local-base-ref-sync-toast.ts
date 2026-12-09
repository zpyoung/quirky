import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { toRuntimeWorktreeSelector } from '@/runtime/runtime-worktree-selector'
import { createBrowserUuid } from '@/lib/browser-uuid'
import type { RuntimeClientTarget } from '../../../../../../shared/runtime-client-target'
import type {
  LocalBaseBranchSyncAction,
  LocalBaseBranchSyncResult,
  LocalBaseOnlyCommits
} from '../../../../../../shared/worktree/base-ref-drift-types'

const running = new Set<string>()

export function localBaseSyncInProgress(toastId: string): boolean {
  return running.has(toastId)
}

export function startLocalBaseSync(args: {
  id: string
  target: RuntimeClientTarget
  worktreeId: string
  branch: string
  commits: LocalBaseOnlyCommits
}): void {
  const { id, target, worktreeId, branch, commits } = args
  if (running.has(id)) {
    return
  }
  const operationId = createBrowserUuid()
  const invoke = (action: LocalBaseBranchSyncAction) =>
    callRuntimeRpc<LocalBaseBranchSyncResult>(
      target,
      'git.localBaseBranchSync',
      { worktree: toRuntimeWorktreeSelector(worktreeId), action },
      { timeoutMs: 60_000 }
    )
  const run = async (kind: 'sync' | 'undo' | 'status'): Promise<void> => {
    if (running.has(id)) {
      return
    }
    running.add(id)
    toast.loading(
      translate(
        'auto.store.slices.worktrees.localBaseSyncPending',
        'Checking the local base branch…'
      ),
      { id }
    )
    const { localOid, remoteOid, remoteTrackingRef } = commits
    let result: LocalBaseBranchSyncResult
    try {
      result = await invoke(
        kind === 'sync'
          ? {
              kind,
              operationId,
              snapshot: { localOid, remoteOid, remoteTrackingRef, localBranch: branch }
            }
          : { kind, operationId }
      )
    } catch {
      result = { status: 'uncertain' }
    } finally {
      running.delete(id)
    }
    if (result.status === 'synced' || result.status === 'restored') {
      toast.success(
        result.status === 'synced'
          ? translate(
              'auto.store.slices.worktrees.localBaseSyncSaved',
              'Your local commits are on {{branch}}.',
              { branch: result.backupBranch }
            )
          : translate(
              'auto.store.slices.worktrees.localBaseSyncRestored',
              'Local base restored. The backup {{branch}} was kept.',
              { branch: result.backupBranch }
            ),
        {
          id,
          duration: Infinity,
          ...(result.status === 'synced'
            ? {
                action: {
                  label: translate('auto.store.slices.worktrees.localBaseSyncUndo', 'Undo'),
                  onClick: () => void run('undo')
                }
              }
            : {})
        }
      )
    } else if (result.status === 'uncertain' || result.status === 'running') {
      toast.warning(
        translate(
          'auto.store.slices.worktrees.localBaseSyncUnconfirmed',
          'Sync result not confirmed. Check the branch and its backup before retrying.'
        ),
        {
          id,
          duration: Infinity,
          ...(kind !== 'undo'
            ? {
                action: {
                  label: translate('auto.store.slices.worktrees.localBaseSyncCheck', 'Check again'),
                  onClick: () => void run('status')
                }
              }
            : {})
        }
      )
    } else {
      const checkedOut = 'reason' in result && result.reason === 'checked_out'
      toast.error(
        checkedOut
          ? translate(
              'auto.store.slices.worktrees.localBaseSyncCheckedOut',
              'The base branch is in use. Switch away from it before syncing.'
            )
          : translate(
              'auto.store.slices.worktrees.localBaseSyncRefused',
              'Could not sync the local base. Check its current tip and retry.'
            ),
        {
          id,
          ...(kind === 'undo' && checkedOut
            ? {
                duration: Infinity,
                action: {
                  label: translate('auto.store.slices.worktrees.localBaseSyncUndo', 'Undo'),
                  onClick: () => void run('undo')
                }
              }
            : {})
        }
      )
    }
  }
  void run('sync')
}
