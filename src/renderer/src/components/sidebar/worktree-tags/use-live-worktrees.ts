import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { getAllWorktreesFromState } from '@/store/selectors'
import { folderWorkspaceToWorktree } from '../../../../../shared/folder-workspace-worktree'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../shared/worktree/types'

/** The current rows for a set of worktrees, so a popover reflects each tag write as it lands. */
export function useLiveWorktrees(snapshots: readonly Worktree[]): Worktree[] {
  const worktreesByRepo = useAppStore((state) => state.worktreesByRepo)
  const folderWorkspaces = useAppStore((state) => state.folderWorkspaces)
  return useMemo(() => {
    const live = new Map<string, Worktree>()
    for (const row of [
      ...getAllWorktreesFromState({ worktreesByRepo }),
      ...(folderWorkspaces ?? []).map(folderWorkspaceToWorktree)
    ]) {
      live.set(getWorktreeHostIdentity(row), row)
    }
    return snapshots.map((snapshot) => live.get(getWorktreeHostIdentity(snapshot)) ?? snapshot)
  }, [folderWorkspaces, snapshots, worktreesByRepo])
}
