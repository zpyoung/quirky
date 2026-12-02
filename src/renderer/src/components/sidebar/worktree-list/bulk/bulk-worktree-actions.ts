import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { canWorktreeHoldGroupMembership } from '../../../../../../shared/fork-worktree-groups/worktree-group-membership'
import { parseWorkspaceKey } from '../../../../../../shared/workspace-scope'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { collectTwinHostsAlsoSlept } from '../../sleep-twin-confirmation'
import { runSleepWorktrees } from '../../sleep-worktree-flow'
import { hasSleepableWorkspaceActivity } from '../../workspace-lineage-menu-actions'

function reportFailedWrites(results: readonly { ok: boolean }[]): void {
  if (results.some((result) => !result.ok)) {
    toast.error(
      translate(
        'auto.components.sidebar.WorktreeBulkBar.writeFailed',
        'Some workspaces couldn’t be updated.'
      )
    )
  }
}

/** Archives every selected workspace; a host without archive-sleep support only stores the flag. */
export async function archiveWorktrees(worktrees: readonly Worktree[]): Promise<void> {
  const { updateWorktreeMeta } = useAppStore.getState()
  reportFailedWrites(
    await Promise.all(
      worktrees.map((worktree) =>
        updateWorktreeMeta(
          worktree.id,
          { isArchived: true },
          { executionHostId: worktree.hostId ?? 'local' }
        )
      )
    )
  )
}

/** Moves each selected worktree into a project group, or out of its group when `groupId` is null. */
export async function setWorktreesProjectGroup(
  worktrees: readonly Worktree[],
  groupId: string | null
): Promise<void> {
  const { updateWorktreeMeta, repos } = useAppStore.getState()
  const holders = worktrees.filter((worktree) => {
    const scope = parseWorkspaceKey(worktree.id)
    return canWorktreeHoldGroupMembership({
      folderWorkspaceId: scope?.type === 'folder' ? scope.folderWorkspaceId : null,
      repoKind: repos.find((repo) => repo.id === worktree.repoId)?.kind
    })
  })
  reportFailedWrites(
    await Promise.all(
      holders.map((worktree) =>
        updateWorktreeMeta(
          worktree.id,
          { projectGroupId: groupId },
          { executionHostId: worktree.hostId ?? 'local' }
        )
      )
    )
  )
}

/** Sleeps the selected workspaces that have anything running, confirming first when a twin would also sleep. */
export function sleepWorktrees(worktrees: readonly Worktree[]): void {
  const state = useAppStore.getState()
  const sleepable = worktrees.filter((worktree) =>
    hasSleepableWorkspaceActivity(worktree.id, state)
  )
  if (sleepable.length === 0) {
    return
  }
  const worktreeIds = sleepable.map((worktree) => worktree.id)
  const hostIds = collectTwinHostsAlsoSlept(state, sleepable)
  if (hostIds.length > 0) {
    state.openModal('confirm-sleep-twin', { worktreeIds, hostIds })
    return
  }
  void runSleepWorktrees(worktreeIds)
}
