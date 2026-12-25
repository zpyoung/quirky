import { useMemo } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { ProjectGroup } from '../../../../../shared/project-group-types'
import type { Repo } from '../../../../../shared/repo-types'
import {
  buildInheritedTagIndex,
  type InheritedTagIndex
} from '../../../../../shared/worktree-tags/inherited-tags'

const NO_GROUPS: readonly ProjectGroup[] = []

let last: {
  repos: readonly Repo[]
  groups: readonly ProjectGroup[]
  index: InheritedTagIndex
} | null = null

/** One index per catalog change, so every reader of a render shares it. */
export function selectInheritedTagIndex(
  state: Pick<AppState, 'repos'> & Partial<Pick<AppState, 'projectGroups'>>
): InheritedTagIndex {
  const groups = state.projectGroups ?? NO_GROUPS
  if (last?.repos !== state.repos || last.groups !== groups) {
    last = { repos: state.repos, groups, index: buildInheritedTagIndex(state.repos, groups) }
  }
  return last.index
}

/** The tags this window's workspaces inherit from their projects and groups. */
export function useInheritedTagIndex(): InheritedTagIndex {
  const repos = useAppStore((state) => state.repos)
  const projectGroups = useAppStore((state) => state.projectGroups)
  return useMemo(() => selectInheritedTagIndex({ repos, projectGroups }), [repos, projectGroups])
}
