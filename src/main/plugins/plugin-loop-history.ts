import {
  listQuery,
  readQuery,
  type LoopHistoryListQuery,
  type LoopHistoryPage,
  type LoopHistoryReadQuery,
  type LoopRecord
} from '../../shared/plugins/loop-history'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { worktreeProjectKey, type ProjectIdentities } from './plugin-project-scopes'

type LoopHistoryReader = {
  list(query: LoopHistoryListQuery, owns: (worktreeId: string) => boolean): LoopHistoryPage
  read(query: LoopHistoryReadQuery, owns: (worktreeId: string) => boolean): LoopRecord
}

export type LoopHistoryPort = {
  /** Null while Loops isn't running, which is not the same as having no loops. */
  reader(): LoopHistoryReader | null
}

function hasHistoryGrant(plugin: ValidDiscoveredPlugin, projectKey: string): boolean {
  const { requires, capabilities } = plugin.manifest
  return (
    requires?.loopHistory === 1 &&
    requires.projects === 1 &&
    requires.invocation === 1 &&
    capabilities.some((c) => c.kind === 'projects:read') &&
    capabilities.some((c) => c.kind === 'loopHistory:read') &&
    !!plugin.projectScopes?.includes(projectKey)
  )
}

function isKnownProject({ projects, folders }: ProjectIdentities, projectKey: string): boolean {
  return (
    projects.some(({ id }) => `project:${id}` === projectKey) ||
    folders.some(({ id }) => `folder:${id}` === projectKey)
  )
}

/** Whether a loop's workspace belongs to this project and to no other. */
function ownsWorkspace(
  catalog: ProjectIdentities,
  projectKey: string
): (worktreeId: string) => boolean {
  const trees = new Map(catalog.worktrees.map((tree) => [tree.id, tree]))
  return (key) => {
    const scope = parseWorkspaceKey(key)
    if (scope?.type === 'folder') {
      return key === projectKey
    }
    const worktreeId = scope?.worktreeId ?? key
    const tree = trees.get(worktreeId)
    const removed = { repoId: getRepoIdFromWorktreeId(worktreeId), projectId: null }
    return (
      worktreeProjectKey(catalog, removed) === projectKey &&
      (!tree || worktreeProjectKey(catalog, tree) === projectKey)
    )
  }
}

/** Answers a plugin's read of what loops did, for one project it was approved for. */
export async function dispatchScopedLoopHistory(
  plugin: ValidDiscoveredPlugin,
  method: 'loopHistory.list' | 'loopHistory.read',
  input: unknown,
  port: LoopHistoryPort | undefined,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  check: () => void
): Promise<LoopHistoryPage | LoopRecord> {
  const { projectKey } = (method === 'loopHistory.list' ? listQuery : readQuery).parse(input)
  if (!port || !catalog) {
    throw new Error('unsupported_contract')
  }
  if (!hasHistoryGrant(plugin, projectKey)) {
    throw new Error('scope_denied')
  }
  const identities = await catalog()
  check()
  const reader = port.reader()
  if (!reader) {
    throw new Error('loop_history_unavailable')
  }
  if (!isKnownProject(identities, projectKey)) {
    throw new Error('project_unavailable')
  }
  const owns = ownsWorkspace(identities, projectKey)
  return method === 'loopHistory.list'
    ? reader.list(listQuery.parse(input), owns)
    : reader.read(readQuery.parse(input), owns)
}
