import { join } from 'node:path'
import { z } from 'zod'
import { projectGrants, type PluginProjectCatalog } from '../../shared/plugins/project-catalog'
import { isQualifiedPluginKey } from '../../shared/plugins/plugin-manifest'

export type ProjectIdentities = Omit<
  PluginProjectCatalog,
  'approved' | 'detached' | 'worktrees'
> & {
  worktrees: (PluginProjectCatalog['worktrees'][number] & {
    branch?: string | null
    head?: string | null
  })[]
}

/** The one project a worktree belongs to; undefined when none or several could own it. */
export function worktreeProjectKey(
  catalog: Pick<ProjectIdentities, 'projects'>,
  tree: Pick<ProjectIdentities['worktrees'][number], 'repoId' | 'projectId'>
): string | undefined {
  const owners = catalog.projects.filter(
    (p) => p.sourceRepoIds.includes(tree.repoId) && (!tree.projectId || tree.projectId === p.id)
  )
  return owners.length === 1 ? `project:${owners[0]!.id}` : undefined
}

export function readProjectGrants(value: string | undefined): Record<string, string[]> {
  if (!value) {
    return {}
  }
  try {
    const config = z
      .record(z.string().refine(isQualifiedPluginKey), projectGrants)
      .parse(JSON.parse(value))
    return Object.fromEntries(
      Object.entries(config).map(([key, ids]) => [key, [...new Set(ids)].sort()])
    )
  } catch {
    return {}
  }
}

/** A function is read on every discovery, so an owner's change applies without a restart. */
export type ProjectGrantsSource = Record<string, string[]> | (() => Record<string, string[]>)

export function currentProjectGrants(
  source: ProjectGrantsSource | undefined
): Record<string, string[]> {
  return (typeof source === 'function' ? source() : source) ?? {}
}

/** Stored grants with every malformed entry dropped, so one bad row cannot void the rest. */
export function normalizeProjectGrants(value: unknown): Record<string, string[]> {
  const record = z.record(z.string(), z.unknown()).safeParse(value)
  const grants: Record<string, string[]> = {}
  for (const [key, ids] of Object.entries(record.data ?? {})) {
    const parsed = projectGrants.safeParse(ids)
    if (isQualifiedPluginKey(key) && parsed.success) {
      grants[key] = [...new Set(parsed.data)].sort()
    }
  }
  return grants
}

export function approvedCatalog(
  input: ProjectIdentities,
  approved: string[]
): PluginProjectCatalog {
  const permitted = new Set(projectGrants.parse(approved))
  const projects = input.projects
    .filter((p) => permitted.has(`project:${p.id}`))
    .map(({ id, displayName, sourceRepoIds }) => ({ id, displayName, sourceRepoIds }))
  const folders = input.folders
    .filter((f) => permitted.has(`folder:${f.id}`))
    .map(({ id, name, projectGroupId }) => ({ id, name, projectGroupId }))
  const repos = new Set(projects.flatMap((p) => p.sourceRepoIds))
  const grants = input.repos
    .filter((r) => repos.has(r.id))
    .map(({ id, projectGroupId }) => ({ id, projectGroupId }))
  const groups = new Map(input.groups.map((g) => [g.id, g]))
  const ancestors = new Set<string>()
  for (const member of [...grants, ...folders]) {
    let key = member.projectGroupId
    while (key && !ancestors.has(key)) {
      ancestors.add(key)
      key = groups.get(key)?.parentGroupId ?? null
    }
  }
  const worktrees = input.worktrees
    .filter((tree) => {
      if (tree.projectId) {
        return projects.some(
          (p) => p.id === tree.projectId && p.sourceRepoIds.includes(tree.repoId)
        )
      }
      return (
        repos.has(tree.repoId) &&
        input.projects.filter((p) => p.sourceRepoIds.includes(tree.repoId)).length === 1
      )
    })
    .map(({ id, repoId, projectId }) => ({ id, repoId, projectId }))
  const live = new Set([
    ...projects.map((p) => `project:${p.id}`),
    ...folders.map((f) => `folder:${f.id}`)
  ])
  return {
    approved,
    projects,
    folders,
    repos: grants,
    worktrees,
    groups: input.groups
      .filter((group) => ancestors.has(group.id))
      .map(({ id, name, parentGroupId }) => ({ id, name, parentGroupId })),
    detached: approved.filter((key) => !live.has(key))
  }
}

/** The workspace's place in a project the plugin was granted, or null when it is not in it. */
export function projectWorkspace(
  approved: PluginProjectCatalog,
  projectKey: string,
  workspaceId: string
): { kind: 'folder' } | { kind: 'worktree'; repoId: string } | null {
  if (workspaceId.startsWith('folder:')) {
    const folderId = workspaceId.slice('folder:'.length)
    return projectKey === workspaceId && approved.folders.some((f) => f.id === folderId)
      ? { kind: 'folder' }
      : null
  }
  if (!workspaceId.startsWith('worktree:')) {
    return null
  }
  const worktreeId = workspaceId.slice('worktree:'.length)
  const owner = approved.projects.find((p) => `project:${p.id}` === projectKey)
  const tree = approved.worktrees.find((w) => w.id === worktreeId)
  return owner &&
    tree &&
    (tree.projectId ? tree.projectId === owner.id : owner.sourceRepoIds.includes(tree.repoId))
    ? { kind: 'worktree', repoId: tree.repoId }
    : null
}

/** Throws unless the approved catalog says this workspace belongs to this project. */
export function requireApprovedWorkspace(
  approved: PluginProjectCatalog,
  projectKey: string,
  workspaceId: string
): void {
  if (!projectWorkspace(approved, projectKey, workspaceId)) {
    throw new Error('scope_denied')
  }
}

export function profileDataDirectory(profileDirectory: string, pluginKey: string): string {
  if (!isQualifiedPluginKey(pluginKey)) {
    throw new Error('scope_denied')
  }
  return join(profileDirectory, 'plugin-data', pluginKey)
}

export function eventProject(
  plugin: { projectScopes?: string[]; projectId?: string },
  method: string,
  key: unknown
) {
  if (!method.startsWith('agents.')) {
    return plugin.projectId!
  }
  if (!plugin.projectScopes && key === undefined) {
    return plugin.projectId!
  }
  if (typeof key !== 'string' || !plugin.projectScopes?.includes(key)) {
    throw new Error('scope_denied')
  }
  return key
}
