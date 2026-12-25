import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { getProjectGroupHostId } from '@/store/slices/project-group-owner-routing'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host'
import type { ProjectGroup } from '../../../../../shared/project-group-types'
import type { Repo } from '../../../../../shared/repo-types'
import type { InheritedTag } from '../../../../../shared/worktree-tags/inherited-tags'
import type { WorktreeTagMutation } from '../../../../../shared/worktree-tags/worktree-tag-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { useInheritedTagIndex } from './use-inherited-tag-index'
import { selectProjectCheckouts } from './project-checkouts'
import {
  assignProjectGroupTags,
  assignRepoTags,
  hostSupportsProjectTags
} from './project-tag-assignment'
import { assignWorktreeTags, type TagWriteResult } from './tag-catalog-store'
import { useLiveWorktrees } from './use-live-worktrees'

/** What gives the workspaces inside it tags they do not hold themselves. */
export type TagParent =
  | { kind: 'project'; repo: Repo }
  | { kind: 'project-group'; group: ProjectGroup }

export type TagSubject = { kind: 'workspaces'; worktrees: readonly Worktree[] } | TagParent

/** One record a tag popover reads and writes. */
export type TagTarget = {
  /** Its own tags; undefined when its host cannot store any on it. */
  tags: readonly string[] | undefined
  inherited: readonly InheritedTag[]
  assign: (change: WorktreeTagMutation) => Promise<TagWriteResult>
}

const NO_WORKTREES: readonly Worktree[] = []

/** The current records behind a subject, so a popover reflects each write as it lands. */
export function useTagTargets(subject: TagSubject): TagTarget[] {
  const live = useLiveWorktrees(subject.kind === 'workspaces' ? subject.worktrees : NO_WORKTREES)
  const inherited = useInheritedTagIndex()
  const repos = useAppStore((state) => state.repos)
  const projects = useAppStore((state) => state.projects)
  const projectHostSetups = useAppStore((state) => state.projectHostSetups)
  const projectGroups = useAppStore((state) => state.projectGroups)
  const runtimeStatusByEnvironmentId = useAppStore((state) => state.runtimeStatusByEnvironmentId)
  return useMemo(() => {
    const hostState = { runtimeStatusByEnvironmentId }
    if (subject.kind === 'workspaces') {
      return live.map((worktree) => ({
        tags: worktree.tags,
        inherited: inherited.inheritedByWorktree(worktree),
        assign: (change) => assignWorktreeTags(worktree, change)
      }))
    }
    if (subject.kind === 'project') {
      return selectProjectCheckouts({ repos, projects, projectHostSetups }, subject.repo).map(
        (repo) => {
          const hostId = getRepoExecutionHostId(repo)
          return {
            tags: hostSupportsProjectTags(hostState, hostId) ? (repo.tags ?? []) : undefined,
            inherited: inherited.inheritedFromGroup(repo.projectGroupId, hostId),
            assign: (change) => assignRepoTags(repo, change)
          }
        }
      )
    }
    const hostId = getProjectGroupHostId(subject.group)
    const group = projectGroups.find(
      (candidate) =>
        candidate.id === subject.group.id && getProjectGroupHostId(candidate) === hostId
    )
    if (!group) {
      return []
    }
    return [
      {
        tags: hostSupportsProjectTags(hostState, hostId) ? (group.tags ?? []) : undefined,
        inherited: inherited.inheritedFromGroup(group.parentGroupId, hostId),
        assign: (change) => assignProjectGroupTags(group, change)
      }
    ]
  }, [
    inherited,
    live,
    projectGroups,
    projectHostSetups,
    projects,
    repos,
    runtimeStatusByEnvironmentId,
    subject
  ])
}
