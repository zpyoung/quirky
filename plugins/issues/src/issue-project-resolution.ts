import type { ProjectCatalog } from './projects'
import { IssuesError } from './issues-error'
import type { z } from 'zod'
import type { IssueTargetSchema } from './issues-params'
import { folderWorkspaceKey, parseWorkspaceKey } from './projects'

export type IssueTarget = z.infer<typeof IssueTargetSchema>

/** Project keys already present in the store, so dead or renamed keys keep resolving. */
export type StoredProjectKeys = { keys: ReadonlySet<string>; aliases: ReadonlyMap<string, string> }

export type ProjectKeyRemap = { from: string; to: string }

const PROJECT_KEY_PREFIX = 'project:'
const FOLDER_KEY_PREFIX = 'folder:'

export function projectKeyFor(projectId: string): string {
  return `${PROJECT_KEY_PREFIX}${projectId}`
}

export function folderKeyFor(folderWorkspaceId: string): string {
  return folderWorkspaceKey(folderWorkspaceId)
}

export function liveProjectKeys(catalog: ProjectCatalog): Set<string> {
  return new Set([
    ...catalog.projects.map((project) => projectKeyFor(project.id)),
    ...catalog.folders.map((folder) => folderKeyFor(folder.id))
  ])
}

/** Display name and source repos for a live project or folder key. */
export function projectIdentityFor(
  projectKey: string,
  catalog: ProjectCatalog
): { displayName: string; sourceRepoIds: string[] } | undefined {
  const project = catalog.projects.find((item) => projectKeyFor(item.id) === projectKey)
  if (project) {
    return { displayName: project.displayName, sourceRepoIds: [...project.sourceRepoIds] }
  }
  const folder = catalog.folders.find((item) => folderKeyFor(item.id) === projectKey)
  return folder ? { displayName: folder.name, sourceRepoIds: [] } : undefined
}

/** One key for mutations and single-project reads. */
export function resolveProjectKey(
  target: IssueTarget,
  catalog: ProjectCatalog,
  stored?: StoredProjectKeys
): string {
  const selectors = [target.workspace, target.project, target.group].filter(
    (value) => value !== undefined
  )
  if (selectors.length === 0) {
    throw new IssuesError('invalid_argument', 'A workspace, project or group target is required')
  }
  if (selectors.length > 1) {
    throw new IssuesError('invalid_argument', 'Pass at most one of workspace, project or group')
  }
  if (target.group !== undefined) {
    throw new IssuesError('invalid_argument', 'Pick a project in this group')
  }
  if (target.workspace !== undefined) {
    return resolveWorkspaceKey(target.workspace, catalog)
  }
  return resolveProjectSelector(target.project ?? '', catalog, stored)
}

/** Keys for combined views: a group target expands to every project and folder inside it. */
export function resolveProjectKeys(
  target: IssueTarget,
  catalog: ProjectCatalog,
  stored?: StoredProjectKeys
): string[] {
  if (target.group === undefined) {
    return [resolveProjectKey(target, catalog, stored)]
  }
  if (target.workspace !== undefined || target.project !== undefined) {
    throw new IssuesError('invalid_argument', 'Pass at most one of workspace, project or group')
  }
  return groupMemberKeys(resolveGroupId(target.group, catalog), catalog)
}

/** Keys of every project and folder workspace in a group and its descendant groups. */
export function groupMemberKeys(groupId: string, catalog: ProjectCatalog): string[] {
  const groupIds = new Set<string>([groupId])
  let grew = true
  while (grew) {
    grew = false
    for (const group of catalog.groups) {
      if (group.parentGroupId && groupIds.has(group.parentGroupId) && !groupIds.has(group.id)) {
        groupIds.add(group.id)
        grew = true
      }
    }
  }
  const repoGroups = new Map(catalog.repos.map((repo) => [repo.id, repo.projectGroupId]))
  const projectKeys = catalog.projects
    .filter((project) =>
      project.sourceRepoIds.some((repoId) => {
        const membership = repoGroups.get(repoId)
        return membership !== undefined && membership !== null && groupIds.has(membership)
      })
    )
    .map((project) => projectKeyFor(project.id))
  const folderKeys = catalog.folders
    .filter((folder) => folder.projectGroupId !== null && groupIds.has(folder.projectGroupId))
    .map((folder) => folderKeyFor(folder.id))
  return [...projectKeys, ...folderKeys]
}

function resolveGroupId(selector: string, catalog: ProjectCatalog): string {
  const exact = catalog.groups.filter((group) => group.id === selector)
  const matches =
    exact.length > 0 ? exact : catalog.groups.filter((group) => group.name === selector)
  if (matches.length === 0) {
    throw new IssuesError('not_found', 'Group is not live')
  }
  if (matches.length > 1) {
    throw new IssuesError('ambiguous', 'Group selector is ambiguous', {
      candidates: matches.map((group) => ({ id: group.id, name: group.name }))
    })
  }
  return matches[0].id
}

function resolveWorkspaceKey(selector: string, catalog: ProjectCatalog): string {
  const scope = parseWorkspaceKey(selector)
  const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : selector
  const worktree = catalog.worktrees.find((item) => item.id === worktreeId)
  if (worktree) {
    return projectKeyForWorktree(worktree.id, catalog)
  }
  const folder = catalog.folders.find(
    (item) => item.id === selector || folderKeyFor(item.id) === selector
  )
  if (!folder) {
    throw new IssuesError('not_found', 'Workspace is not live')
  }
  return folderKeyFor(folder.id)
}

function projectKeyForWorktree(worktreeId: string, catalog: ProjectCatalog): string {
  const tree = catalog.worktrees.find((item) => item.id === worktreeId)
  const owners = catalog.projects.filter(
    (item) =>
      tree &&
      item.sourceRepoIds.includes(tree.repoId) &&
      (!tree.projectId || item.id === tree.projectId)
  )
  if (owners.length === 1) {
    return projectKeyFor(owners[0].id)
  }
  if (owners.length > 1) {
    throw new IssuesError('ambiguous', 'Workspace has multiple projects')
  }
  throw new IssuesError('not_found', 'Workspace has no project')
}

function resolveProjectSelector(
  selector: string,
  catalog: ProjectCatalog,
  stored?: StoredProjectKeys
): string {
  const resolved = stored?.aliases.get(selector) ?? selector
  const wantsFolder = resolved.startsWith(FOLDER_KEY_PREFIX)
  const wantsProject = resolved.startsWith(PROJECT_KEY_PREFIX)
  const projects = wantsFolder
    ? []
    : catalog.projects.filter(
        (project) => projectKeyFor(project.id) === resolved || project.id === resolved
      )
  const folders = wantsProject
    ? []
    : catalog.folders.filter(
        (folder) => folderKeyFor(folder.id) === resolved || folder.id === resolved
      )
  const keys = [
    ...projects.map((project) => projectKeyFor(project.id)),
    ...folders.map((folder) => folderKeyFor(folder.id))
  ]
  if (keys.length > 1) {
    throw new IssuesError('ambiguous', 'Project selector matches more than one project', {
      candidates: keys
    })
  }
  if (keys.length === 1) {
    return keys[0]
  }
  if (stored?.keys.has(resolved) && catalog.detached?.includes(resolved)) {
    return resolved
  }
  throw new IssuesError('not_found', 'Project is not live')
}

/**
 * Identity succession: a stored project key whose project id is gone maps to the single live
 * project with the same source repos, unless that project already holds rows of its own.
 */
export function planProjectKeyRemaps(
  stored: { projectKey: string; sourceRepoIds: string[] }[],
  catalog: ProjectCatalog
): ProjectKeyRemap[] {
  const live = liveProjectKeys(catalog)
  const approvedDetached = catalog.detached ? new Set(catalog.detached) : null
  const storedKeys = new Set(stored.map((row) => row.projectKey))
  const remaps: ProjectKeyRemap[] = []
  for (const row of stored) {
    if (approvedDetached && !approvedDetached.has(row.projectKey)) {
      continue
    }
    if (!row.projectKey.startsWith(PROJECT_KEY_PREFIX) || live.has(row.projectKey)) {
      continue
    }
    if (row.sourceRepoIds.length === 0) {
      continue
    }
    const successors = catalog.projects.filter((project) =>
      sameIds(project.sourceRepoIds, row.sourceRepoIds)
    )
    if (successors.length !== 1) {
      continue
    }
    const to = projectKeyFor(successors[0].id)
    if (storedKeys.has(to) || remaps.some((remap) => remap.to === to)) {
      continue
    }
    remaps.push({ from: row.projectKey, to })
  }
  return remaps
}

function sameIds(left: string[], right: string[]): boolean {
  if (left.length !== right.length) {
    return false
  }
  const rightSet = new Set(right)
  return left.every((id) => rightSet.has(id))
}
