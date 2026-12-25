import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../execution-host'
import type { FolderWorkspace } from '../folder-workspace-types'
import {
  getFolderWorkspaceWorktreeHostId,
  projectGroupIdFromRepoId
} from '../folder-workspace-worktree'
import type { ProjectGroup } from '../project-group-types'
import type { Repo } from '../repo-types'
import type { Worktree } from '../worktree/types'
import { normalizeTagName } from './worktree-tag-types'

/** A tag a workspace has through its project or a group, never written to the workspace itself. */
export type InheritedTag = {
  name: string
  source: { kind: 'project' | 'project-group'; name: string }
}

type TaggedRepo = Pick<
  Repo,
  'id' | 'displayName' | 'connectionId' | 'executionHostId' | 'projectGroupId' | 'tags'
>
type TaggedGroup = Pick<
  ProjectGroup,
  'id' | 'name' | 'parentGroupId' | 'connectionId' | 'executionHostId' | 'tags'
>
type InheritingWorktree = Pick<Worktree, 'repoId' | 'hostId' | 'projectGroupId' | 'tags'>
type InheritingFolder = Pick<
  FolderWorkspace,
  'projectGroupId' | 'executionHostId' | 'connectionId' | 'tags'
>

/** Reads a workspace's tags as filters and Group by tag match them: its own, then inherited ones. */
export type WorkspaceTagReader = {
  tagsOfWorktree: (worktree: InheritingWorktree) => readonly string[] | undefined
  tagsOfFolderWorkspace: (folder: InheritingFolder) => readonly string[] | undefined
}

export type InheritedTagIndex = WorkspaceTagReader & {
  /** What the workspace inherits beyond its own tags; the project's first, then the nearest group's. */
  inheritedByWorktree: (worktree: InheritingWorktree) => readonly InheritedTag[]
  inheritedByFolderWorkspace: (folder: InheritingFolder) => readonly InheritedTag[]
  /** What a new worktree of this project would inherit. */
  inheritedFromProject: (
    repo: Pick<TaggedRepo, 'id' | 'connectionId' | 'executionHostId'>
  ) => readonly InheritedTag[]
  /** What a project or group placed in this group inherits from it and every group around it. */
  inheritedFromGroup: (
    groupId: string | null | undefined,
    hostId?: ExecutionHostId
  ) => readonly InheritedTag[]
}

const NONE: readonly InheritedTag[] = []

/** What an index answers while no project or group carries a tag. */
export const DIRECT_TAGS_ONLY: InheritedTagIndex = {
  tagsOfWorktree: (worktree) => worktree.tags,
  tagsOfFolderWorkspace: (folder) => folder.tags,
  inheritedByWorktree: () => NONE,
  inheritedByFolderWorkspace: () => NONE,
  inheritedFromProject: () => NONE,
  inheritedFromGroup: () => NONE
}

/**
 * The tags a row matches. A row that reports no tag field came from a host without tags, and stays
 * unknown unless a tagged project or group on that host proves otherwise.
 */
export function matchingTags(
  direct: readonly string[] | undefined,
  inherited: readonly string[] | undefined
): readonly string[] | undefined {
  if (!inherited?.length) {
    return direct
  }
  const names = new Map<string, string>()
  for (const name of [...(direct ?? []), ...inherited]) {
    const key = normalizeTagName(name)
    if (key && !names.has(key)) {
      names.set(key, name)
    }
  }
  return [...names.values()]
}

/** The inherited names a host stamps on a row it lists; nothing when there are none. */
export function inheritedTagFields(inherited: readonly InheritedTag[]): {
  inheritedTags?: string[]
} {
  return inherited.length > 0 ? { inheritedTags: inherited.map((tag) => tag.name) } : {}
}

function dedupe(
  inherited: readonly InheritedTag[],
  direct: readonly string[] | undefined
): readonly InheritedTag[] {
  if (inherited.length === 0) {
    return NONE
  }
  const seen = new Set((direct ?? []).map(normalizeTagName))
  return inherited.filter(({ name }) => {
    const key = normalizeTagName(name)
    if (!key || seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

function copiesById<T extends { id: string }>(entries: readonly T[]): Map<string, T[]> {
  const byId = new Map<string, T[]>()
  for (const entry of entries) {
    const copies = byId.get(entry.id)
    if (copies) {
      copies.push(entry)
    } else {
      byId.set(entry.id, [entry])
    }
  }
  return byId
}

/**
 * How project and group tags reach workspaces: a worktree inherits its project's tags plus those of
 * the group it sits in (its own placement first, else its project's) and every group around that
 * one. A folder workspace inherits from its group the same way. Nothing is copied, so moving a
 * project or removing a group changes only what is inherited.
 *
 * `groups` must be the unfiltered list: a group the sidebar hides still passes its tags down.
 */
export function buildInheritedTagIndex(
  repos: readonly TaggedRepo[],
  groups: readonly TaggedGroup[]
): InheritedTagIndex {
  const isTagged =
    repos.some((repo) => repo.tags?.length) || groups.some((group) => group.tags?.length)
  if (!isTagged) {
    return DIRECT_TAGS_ONLY
  }
  const reposById = copiesById(repos)
  const groupsById = copiesById(groups)
  const byGroup = new Map<TaggedGroup, readonly InheritedTag[]>()

  // The same id can live on two hosts, so a workspace reads its own host's copy.
  const groupOn = (groupId: string, hostId: ExecutionHostId): TaggedGroup | undefined => {
    const copies = groupsById.get(groupId)
    return copies?.find((group) => getRepoExecutionHostId(group) === hostId) ?? copies?.at(-1)
  }
  const ofGroupChain = (group: TaggedGroup): readonly InheritedTag[] => {
    const cached = byGroup.get(group)
    if (cached) {
      return cached
    }
    const tags: InheritedTag[] = []
    const visited = new Set<string>()
    let current: TaggedGroup | undefined = group
    while (current && !visited.has(current.id)) {
      visited.add(current.id)
      const source = { kind: 'project-group', name: current.name } as const
      for (const name of current.tags ?? []) {
        tags.push({ name, source })
      }
      current = current.parentGroupId
        ? groupOn(current.parentGroupId, getRepoExecutionHostId(current))
        : undefined
    }
    byGroup.set(group, tags)
    return tags
  }
  const ofGroup = (
    groupId: string | null | undefined,
    hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
  ): readonly InheritedTag[] => {
    const group = groupId ? groupOn(groupId, hostId) : undefined
    return group ? ofGroupChain(group) : NONE
  }
  const repoOf = (repoId: string, hostId: ExecutionHostId | undefined): TaggedRepo | undefined => {
    const copies = reposById.get(repoId)
    return (
      copies?.find(
        (repo) => getRepoExecutionHostId(repo) === (hostId ?? LOCAL_EXECUTION_HOST_ID)
      ) ?? (hostId === undefined && copies?.length === 1 ? copies[0] : undefined)
    )
  }
  const ofProject = (
    repo: TaggedRepo | undefined,
    hostId: ExecutionHostId | undefined,
    ownGroupId: string | null | undefined
  ): readonly InheritedTag[] => {
    const own = ownGroupId && groupsById.has(ownGroupId) ? ownGroupId : repo?.projectGroupId
    const fromGroups = ofGroup(own, hostId)
    if (!repo?.tags?.length) {
      return fromGroups
    }
    const source = { kind: 'project', name: repo.displayName } as const
    return [...repo.tags.map((name): InheritedTag => ({ name, source })), ...fromGroups]
  }
  const inheritedByWorktree = (worktree: InheritingWorktree): readonly InheritedTag[] => {
    const folderGroupId = projectGroupIdFromRepoId(worktree.repoId)
    if (folderGroupId) {
      return dedupe(ofGroup(folderGroupId, worktree.hostId), worktree.tags)
    }
    const repo = repoOf(worktree.repoId, worktree.hostId)
    const hostId = worktree.hostId ?? (repo ? getRepoExecutionHostId(repo) : undefined)
    return dedupe(ofProject(repo, hostId, worktree.projectGroupId), worktree.tags)
  }
  const inheritedByFolderWorkspace = (folder: InheritingFolder): readonly InheritedTag[] =>
    dedupe(ofGroup(folder.projectGroupId, getFolderWorkspaceWorktreeHostId(folder)), folder.tags)
  const names = (inherited: readonly InheritedTag[]): string[] => inherited.map(({ name }) => name)
  return {
    inheritedByWorktree,
    inheritedByFolderWorkspace,
    inheritedFromProject: (project) => {
      const hostId = getRepoExecutionHostId(project)
      return dedupe(ofProject(repoOf(project.id, hostId), hostId, null), undefined)
    },
    inheritedFromGroup: (groupId, hostId) => dedupe(ofGroup(groupId, hostId), undefined),
    tagsOfWorktree: (worktree) => matchingTags(worktree.tags, names(inheritedByWorktree(worktree))),
    tagsOfFolderWorkspace: (folder) =>
      matchingTags(folder.tags, names(inheritedByFolderWorkspace(folder)))
  }
}
