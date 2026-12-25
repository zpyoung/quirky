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
import type { ProjectSourceAccess } from './plugin-project-source-access'

type LoopHistoryReader = {
  list(query: LoopHistoryListQuery, owns: (worktreeId: string) => boolean): LoopHistoryPage
  read(query: LoopHistoryReadQuery, owns: (worktreeId: string) => boolean): LoopRecord
}

export type LoopHistoryPort = {
  /** Null while Loops isn't running, which is not the same as having no loops. */
  reader(): LoopHistoryReader | null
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
  access: ProjectSourceAccess,
  check: () => void
): Promise<LoopHistoryPage | LoopRecord> {
  const { projectKey } = (method === 'loopHistory.list' ? listQuery : readQuery).parse(input)
  if (!port) {
    throw new Error('unsupported_contract')
  }
  const identities = await access.identities(plugin, projectKey, check)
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
