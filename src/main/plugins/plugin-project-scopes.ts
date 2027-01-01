import { join } from 'node:path'
import { z } from 'zod'
import {
  projectGrants,
  projectScope,
  type PluginProjectCatalog
} from '../../shared/plugins/project-catalog'
import { isQualifiedPluginKey } from '../../shared/plugins/plugin-manifest'
import { answersHost } from '../../shared/plugins/plugin-request-manifest'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { projectOfWorktree } from './worktree-project'

export type ProjectIdentities = Omit<
  PluginProjectCatalog,
  'approved' | 'detached' | 'worktrees'
> & {
  worktrees: (PluginProjectCatalog['worktrees'][number] & {
    branch?: string | null
    head?: string | null
    /** Unknown for a worktree that Quirky didn't make. */
    createdAt?: number
  })[]
}

/** The one project a worktree belongs to; undefined when none or several could own it. */
export function worktreeProjectKey(
  catalog: Pick<ProjectIdentities, 'projects'>,
  tree: Pick<ProjectIdentities['worktrees'][number], 'repoId' | 'projectId'>
): string | undefined {
  const owner = projectOfWorktree(catalog.projects, tree)
  return owner && `project:${owner.id}`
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

/** The owner can withdraw a project while a plugin still runs, so the stored grant counts too. */
export function holdsProjectGrant(
  plugin: { pluginKey: string; projectScopes?: string[] },
  projectKey: string,
  grants: ProjectGrantsSource | undefined
): boolean {
  const stored = grants ? currentProjectGrants(grants)[plugin.pluginKey] : plugin.projectScopes
  return Boolean(plugin.projectScopes?.includes(projectKey) && stored?.includes(projectKey))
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

export type ProjectWithdrawals = Record<string, Record<string, number>>
const withdrawalCounts = z.record(z.string(), z.int().nonnegative())

export function normalizeProjectWithdrawals(value: unknown): ProjectWithdrawals {
  const record = z.record(z.string(), z.unknown()).safeParse(value)
  return Object.fromEntries(
    Object.entries(record.data ?? {}).flatMap(([key, counts]) => {
      const parsed = withdrawalCounts.safeParse(counts)
      return parsed.success ? [[key, parsed.data]] : []
    })
  )
}

const exclusions = z.array(projectScope)

export function futureProjectExclusions(
  settings: { pluginFutureProjectExclusions?: Record<string, string[]> },
  pluginKey: string
): string[] | undefined {
  return exclusions.safeParse(settings.pluginFutureProjectExclusions?.[pluginKey]).data
}

/** The settings that replace one plugin's grants, counting each project it loses. */
export function projectGrantUpdate(
  settings: {
    pluginProjectGrants?: unknown
    pluginProjectWithdrawals?: unknown
    pluginFutureProjectExclusions?: Record<string, string[]>
  },
  pluginKey: string,
  keys: string[],
  excluded?: string[]
) {
  const future = { ...settings.pluginFutureProjectExclusions }
  if (keys.length && excluded) {
    future[pluginKey] = excluded
  } else {
    delete future[pluginKey]
  }
  const { [pluginKey]: held = [], ...others } = normalizeProjectGrants(settings.pluginProjectGrants)
  const withdrawals = normalizeProjectWithdrawals(settings.pluginProjectWithdrawals)
  const before = withdrawals[pluginKey] ?? {}
  const lost = held.filter((key) => !keys.includes(key))
  const counts = Object.fromEntries(lost.map((key) => [key, (before[key] ?? 0) + 1]))
  return {
    pluginProjectGrants: keys.length > 0 ? { ...others, [pluginKey]: keys } : others,
    pluginFutureProjectExclusions: future,
    pluginProjectWithdrawals:
      lost.length > 0 ? { ...withdrawals, [pluginKey]: { ...before, ...counts } } : withdrawals
  }
}

/** Tells a plugin that starts reviewed work whether an approval is still the one it knew. */
export function withdrawalsOf(
  { pluginKey, manifest, projectScopes = [] }: ValidDiscoveredPlugin,
  read: (() => ProjectWithdrawals) | undefined
): Pick<PluginProjectCatalog, 'withdrawals'> {
  if (manifest.requires?.['sessions.reviewedStart'] !== 1) {
    return {}
  }
  const counts = read?.()[pluginKey] ?? {}
  return { withdrawals: Object.fromEntries(projectScopes.map((key) => [key, counts[key] ?? 0])) }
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
      const owner = worktreeProjectKey(input, tree)
      return owner !== undefined && permitted.has(owner)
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

/** The provider route whose answer depends on the branch of a worktree. */
export const AGENT_MANIFEST = { name: 'agentManifest', version: 1 } as const

/** Adds branch names only for a plugin that declares it answers the agent manifest for the host. */
export function withWorktreeBranches(
  { manifest }: ValidDiscoveredPlugin,
  catalog: PluginProjectCatalog,
  identities: ProjectIdentities
): PluginProjectCatalog {
  if (!answersHost(manifest, AGENT_MANIFEST)) {
    return catalog
  }
  const branches = new Map(
    identities.worktrees.flatMap((tree) =>
      tree.branch ? [[tree.id, tree.branch.replace(/^refs\/heads\//, '')] as const] : []
    )
  )
  return {
    ...catalog,
    worktrees: catalog.worktrees.map((tree) =>
      branches.has(tree.id) ? { ...tree, branch: branches.get(tree.id) } : tree
    )
  }
}

/** Every workspace that the approved catalog says belongs to this project or folder. */
export function projectWorkspaceIds(approved: PluginProjectCatalog, projectKey: string): string[] {
  if (projectKey.startsWith('folder:')) {
    return approved.folders.some((folder) => `folder:${folder.id}` === projectKey)
      ? [projectKey]
      : []
  }
  const owner = approved.projects.find((project) => `project:${project.id}` === projectKey)
  return owner
    ? approved.worktrees
        .filter((tree) =>
          tree.projectId ? tree.projectId === owner.id : owner.sourceRepoIds.includes(tree.repoId)
        )
        .map((tree) => `worktree:${tree.id}`)
    : []
}

/** The project's repositories that no other project uses and whose every worktree is its own. */
export function soleRepoIds(catalog: ProjectIdentities, projectKey: string): string[] {
  const owner = catalog.projects.find((project) => `project:${project.id}` === projectKey)
  return (owner?.sourceRepoIds ?? []).filter(
    (repoId) =>
      catalog.projects.every((p) => p === owner || !p.sourceRepoIds.includes(repoId)) &&
      catalog.worktrees.every(
        (tree) => tree.repoId !== repoId || worktreeProjectKey(catalog, tree) === projectKey
      )
  )
}

/** The workspace's place in a project the plugin was granted, or null when it is not in it. */
export function projectWorkspace(
  approved: PluginProjectCatalog,
  projectKey: string,
  workspaceId: string
): { kind: 'folder' } | { kind: 'worktree'; repoId: string } | null {
  if (!projectWorkspaceIds(approved, projectKey).includes(workspaceId)) {
    return null
  }
  const tree = approved.worktrees.find(({ id }) => `worktree:${id}` === workspaceId)
  return tree ? { kind: 'worktree', repoId: tree.repoId } : { kind: 'folder' }
}

/** The one project a worktree or folder workspace belongs to, or null when that isn't certain. */
export function projectOfWorkspace(workspace: string, catalog: ProjectIdentities): string | null {
  const key = parseWorkspaceKey(workspace)
  const id = key?.type === 'folder' ? key.folderWorkspaceId : (key?.worktreeId ?? workspace)
  const folders = key?.type === 'worktree' ? [] : catalog.folders.filter((f) => f.id === id)
  const trees = key?.type === 'folder' ? [] : catalog.worktrees.filter((w) => w.id === id)
  if (trees.length + folders.length !== 1) {
    return null
  }
  const tree = trees[0]
  // Resolve ambiguity against all projects before filtering by the caller's grants.
  return tree ? (worktreeProjectKey(catalog, tree) ?? null) : `folder:${id}`
}

/** What a client names instead of a project, for a view that sits beside a workspace. */
export type ProjectTarget = { projectKey?: string; workspace?: string }

/** The project a client means. Null when its workspace belongs to another one or to none. */
export async function projectOfTarget(
  { projectKey, workspace }: ProjectTarget,
  catalog: (() => Promise<ProjectIdentities>) | undefined
): Promise<string | null> {
  if (!workspace) {
    return projectKey ?? null
  }
  const identities = await catalog?.().catch(() => {
    // The cause could name a path on this host.
    throw new Error('workspace_unavailable')
  })
  const owner = identities ? projectOfWorkspace(workspace, identities) : null
  return !projectKey || projectKey === owner ? owner : null
}

/** Throws unless the approved catalog says this workspace belongs to this project. */
export function requireApprovedWorkspace(
  approved: PluginProjectCatalog,
  projectKey: string,
  workspaceId: string
): void {
  if (!projectWorkspaceIds(approved, projectKey).includes(workspaceId)) {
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
