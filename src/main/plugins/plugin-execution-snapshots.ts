import {
  executionSnapshotRunParams,
  executionSnapshotRunResult,
  executionSnapshotStateParams,
  executionSnapshotStateResult,
  type ExecutionSnapshotRunRequest,
  type ExecutionSnapshotRunResult,
  type ExecutionSnapshotStateQuery,
  type ExecutionSnapshotStateResult
} from '../../shared/plugins/execution-snapshots'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { approvedCatalog, type ProjectIdentities } from './plugin-project-scopes'

export type ExecutionSnapshotsPort = {
  readState(query: ExecutionSnapshotStateQuery): Promise<ExecutionSnapshotStateResult>
  run(
    pluginKey: string,
    request: ExecutionSnapshotRunRequest,
    signal: AbortSignal
  ): Promise<ExecutionSnapshotRunResult>
}

function hasSnapshotGrant(plugin: ValidDiscoveredPlugin, projectKey: string): boolean {
  return (
    plugin.manifest.requires?.executionSnapshots === 1 &&
    plugin.manifest.requires.projects === 1 &&
    plugin.manifest.requires.invocation === 1 &&
    plugin.manifest.capabilities.some((c) => c.kind === 'projects:read') &&
    plugin.manifest.capabilities.some((c) => c.kind === 'executionSnapshots:run') &&
    !!plugin.projectScopes?.includes(projectKey)
  )
}

async function verifyWorkspaceScope(
  plugin: ValidDiscoveredPlugin,
  projectKey: string,
  workspaceId: string,
  catalog: () => Promise<ProjectIdentities>,
  check: () => void
): Promise<void> {
  if (!hasSnapshotGrant(plugin, projectKey)) {
    throw new Error('scope_denied')
  }
  const approved = approvedCatalog(await catalog(), plugin.projectScopes!)
  check()
  if (workspaceId.startsWith('folder:')) {
    const folderId = workspaceId.slice('folder:'.length)
    if (projectKey !== workspaceId || !approved.folders.some((f) => f.id === folderId)) {
      throw new Error('scope_denied')
    }
    return
  }
  if (workspaceId.startsWith('worktree:')) {
    const worktreeId = workspaceId.slice('worktree:'.length)
    const owner = approved.projects.find((p) => `project:${p.id}` === projectKey)
    const tree = approved.worktrees.find((w) => w.id === worktreeId)
    if (
      !owner ||
      !tree ||
      (tree.projectId ? tree.projectId !== owner.id : !owner.sourceRepoIds.includes(tree.repoId))
    ) {
      throw new Error('scope_denied')
    }
    return
  }
  throw new Error('scope_denied')
}

/** Reads workspace git/folder state after verifying project and workspace grants. */
export async function readScopedExecutionState(
  plugin: ValidDiscoveredPlugin,
  input: unknown,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  port: ExecutionSnapshotsPort | undefined,
  check: () => void
): Promise<ExecutionSnapshotStateResult> {
  const query = executionSnapshotStateParams.parse(input)
  if (!catalog || !port) {
    throw new Error('unsupported_contract')
  }
  await verifyWorkspaceScope(plugin, query.projectKey, query.workspaceId, catalog, check)
  const result = await port.readState(query)
  await verifyWorkspaceScope(plugin, query.projectKey, query.workspaceId, catalog, check)
  return executionSnapshotStateResult.parse(result)
}

/** Runs a bounded command inside an isolated workspace snapshot without mutating the source tree. */
export async function runScopedExecutionSnapshot(
  plugin: ValidDiscoveredPlugin,
  input: unknown,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  port: ExecutionSnapshotsPort | undefined,
  check: () => void,
  signal: AbortSignal
): Promise<ExecutionSnapshotRunResult> {
  const request = executionSnapshotRunParams.parse(input)
  if (!catalog || !port) {
    throw new Error('unsupported_contract')
  }
  await verifyWorkspaceScope(plugin, request.projectKey, request.workspaceId, catalog, check)
  const result = await port.run(plugin.pluginKey, request, signal)
  await verifyWorkspaceScope(plugin, request.projectKey, request.workspaceId, catalog, check)
  return executionSnapshotRunResult.parse(result)
}

export function dispatchScopedExecutionSnapshot(
  plugin: ValidDiscoveredPlugin,
  method: 'executionSnapshots.readState' | 'executionSnapshots.run',
  input: unknown,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  port: ExecutionSnapshotsPort | undefined,
  check: () => void,
  signal: AbortSignal
) {
  return method === 'executionSnapshots.readState'
    ? readScopedExecutionState(plugin, input, catalog, port, check)
    : runScopedExecutionSnapshot(plugin, input, catalog, port, check, signal)
}
