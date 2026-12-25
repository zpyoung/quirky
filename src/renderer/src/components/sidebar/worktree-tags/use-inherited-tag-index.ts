import { useMemo } from 'react'
import { useAppStore } from '@/store'
import type { InheritedTagIndex } from '../../../../../shared/worktree-tags/inherited-tags'
import { selectInheritedTagIndex } from './inherited-tag-index'

/** The tags this window's workspaces inherit from their projects and groups. */
export function useInheritedTagIndex(): InheritedTagIndex {
  const repos = useAppStore((state) => state.repos)
  const projectGroups = useAppStore((state) => state.projectGroups)
  return useMemo(() => selectInheritedTagIndex({ repos, projectGroups }), [repos, projectGroups])
}
