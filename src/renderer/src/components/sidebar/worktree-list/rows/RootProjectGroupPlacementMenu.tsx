import type { JSX } from 'react'
import { toast } from 'sonner'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { getProjectGroupHostId } from '@/store/slices/project-group-owner-routing'
import { isRepoHidden } from '../../../../../../shared/hidden-projects'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host'
import { getEffectiveProjectGroupManualRank } from '../../../../../../shared/project-groups'
import { getLogicalRepoOrderRankById } from '../../../../../../shared/project-section-order'
import type { ProjectGroup } from '../../../../../../shared/project-group-types'

export function RootProjectGroupPlacementMenu({
  group
}: {
  group: ProjectGroup
}): JSX.Element | null {
  const repos = useAppStore((s) => s.repos)
  const groups = useAppStore((s) => s.projectGroups)
  const hostId = getProjectGroupHostId(group)
  const groupIds = new Set(
    groups.filter((item) => getProjectGroupHostId(item) === hostId).map((item) => item.id)
  )
  const order = getLogicalRepoOrderRankById(repos.map((repo) => repo.id))
  const roots = repos
    .filter(
      (repo) =>
        !isRepoHidden(repo) &&
        getRepoExecutionHostId(repo) === hostId &&
        (!repo.projectGroupId || !groupIds.has(repo.projectGroupId))
    )
    .map((repo) => ({ repo, rank: getEffectiveProjectGroupManualRank(repo, order) }))
    .sort((left, right) => left.rank - right.rank)
  if (!roots.length && group.rootProjectOrder === undefined) {
    return null
  }
  const place = async (rank: number | null): Promise<void> => {
    const updated = await useAppStore
      .getState()
      .updateProjectGroup(group.id, { rootProjectOrder: rank }, { hostId })
    if (!updated) {
      toast.error(
        translate(
          'auto.components.sidebar.WorktreeList.projectGroupOrderFailed',
          'Could not reorder the group. Check the host connection and version.'
        )
      )
    }
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        {translate('auto.components.sidebar.WorktreeList.placeProjectGroup', 'Place group')}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-72 overflow-y-auto scrollbar-sleek">
        <DropdownMenuItem onSelect={() => void place(null)}>
          {translate('auto.components.sidebar.WorktreeList.placeGroupFirst', 'Before projects')}
        </DropdownMenuItem>
        {roots.map(({ repo, rank }, index) => {
          const next = roots[index + 1]?.rank
          return (
            <DropdownMenuItem
              key={repo.id}
              onSelect={() =>
                void place(
                  next !== undefined && next > rank ? rank + (next - rank) / 2 : rank + 0.5
                )
              }
            >
              {translate(
                'auto.components.sidebar.WorktreeList.placeGroupAfter',
                'After {{project}}',
                { project: repo.displayName }
              )}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}
