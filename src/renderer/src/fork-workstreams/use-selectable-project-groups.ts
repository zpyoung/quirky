import { useMemo } from 'react'
import type { ProjectGroup } from '../../../shared/project-group-types'
import { useAppStore } from '@/store'
import { isWorkstreamHomeProjectGroup, selectWorkstreamHomeGroupIds } from './workstream-selectors'

type GroupIdentity = Pick<ProjectGroup, 'id' | 'name' | 'parentPath'>

/** Project groups a user may pick as a destination: everything except the hidden workstream home group. */
export function useSelectableProjectGroups<T extends GroupIdentity>(
  projectGroups: readonly T[]
): readonly T[] {
  const homeGroupIds = useAppStore(selectWorkstreamHomeGroupIds)
  return useMemo(
    () => projectGroups.filter((group) => !isWorkstreamHomeProjectGroup(group, homeGroupIds)),
    [projectGroups, homeGroupIds]
  )
}
