import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { getAllWorktreesFromState } from '@/store/selectors'
import { translate } from '@/i18n/i18n'
import { folderWorkspaceToWorktree } from '../../../../../shared/folder-workspace-worktree'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { TAG_NAME_MAX } from '../../../../../shared/worktree-tags/worktree-tag-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { TagWriteResult } from './tag-catalog-store'

/** The user-facing sentence for a failed tag write. */
export function describeTagWriteFailure(result: Extract<TagWriteResult, { ok: false }>): string {
  if (result.code === 'invalid_tag_name') {
    return translate(
      'auto.components.sidebar.worktreeTagActions.invalidName',
      'Tag names need 1 to {{max}} characters.',
      { max: TAG_NAME_MAX }
    )
  }
  if (result.code === 'unsupported_host') {
    return translate(
      'auto.components.sidebar.worktreeTagActions.unsupportedHost',
      'This workspace’s host doesn’t support tags yet.'
    )
  }
  if (result.code === 'host_unreachable') {
    return translate(
      'auto.components.sidebar.worktreeTagActions.hostUnreachable',
      'A host couldn’t be updated. Try again when it reconnects.'
    )
  }
  return (
    result.message ??
    translate('auto.components.sidebar.worktreeTagActions.writeFailed', 'Couldn’t update tags.')
  )
}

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
