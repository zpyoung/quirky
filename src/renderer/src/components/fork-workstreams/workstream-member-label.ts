import type { FolderWorkspace } from '../../../../shared/folder-workspace-types'
import type { Workstream } from '../../../../shared/fork-workstreams/workstream-types'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import type { Worktree } from '../../../../shared/worktree/types'

function stripBranchRef(branch: string): string {
  return branch.replace(/^refs\/heads\//, '')
}

/** Readable name for a member workspace: its branch, else the worktree or folder name from the catalog. */
export function workstreamMemberLabel(args: {
  member: Pick<Workstream['members'][number], 'workspaceKey' | 'branch'>
  worktreeById: ReadonlyMap<string, Worktree>
  folderWorkspaces: readonly FolderWorkspace[]
}): string {
  const { member, worktreeById, folderWorkspaces } = args
  const scope = parseWorkspaceKey(member.workspaceKey)
  const worktree = scope?.type === 'worktree' ? worktreeById.get(scope.worktreeId) : undefined
  const folder =
    scope?.type === 'folder'
      ? folderWorkspaces.find((candidate) => candidate.id === scope.folderWorkspaceId)
      : undefined
  const branch = member.branch ?? worktree?.branch
  return (
    (branch ? stripBranchRef(branch) : null) ??
    worktree?.displayName ??
    folder?.name ??
    member.workspaceKey
  )
}
