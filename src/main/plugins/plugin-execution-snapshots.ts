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

export type AuthorizeWorkstreamRead = (
  query: ExecutionSnapshotStateQuery
) => Promise<ExecutionSnapshotStateQuery>

async function resolveWorkspaceScope(
  plugin: ValidDiscoveredPlugin,
  query: ExecutionSnapshotStateQuery,
  catalog: () => Promise<ProjectIdentities>,
  check: () => void,
  authorizeWorkstreamRead?: AuthorizeWorkstreamRead
): Promise<ExecutionSnapshotStateQuery> {
  check()
  let resolved = query
  if (query.scope) {
    try {
      if (!authorizeWorkstreamRead) {
        throw new Error('scope_denied')
      }
      resolved = await authorizeWorkstreamRead(query)
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'scope_denied') {
        throw error
      }
      // an expired cross-project lease must not revoke ordinary owner-project access.
      const { scope: _scope, ...ordinary } = query
      resolved = ordinary
    }
  }
  await verifyWorkspaceScope(plugin, resolved.projectKey, resolved.workspaceId, catalog, check)
  return resolved
}

function confirmWorkspaceScope(
  resolved: ExecutionSnapshotStateQuery,
  confirmed: ExecutionSnapshotStateQuery
): void {
  if (
    confirmed.projectKey !== resolved.projectKey ||
    confirmed.workspaceId !== resolved.workspaceId ||
    confirmed.hostId !== resolved.hostId
  ) {
    throw new Error('scope_denied')
  }
}

/** Reads workspace state after verifying grants and any run-bound workstream membership. */
export async function readScopedExecutionState(
  plugin: ValidDiscoveredPlugin,
  input: unknown,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  port: ExecutionSnapshotsPort | undefined,
  check: () => void,
  authorizeWorkstreamRead?: AuthorizeWorkstreamRead
): Promise<ExecutionSnapshotStateResult> {
  const query = executionSnapshotStateParams.parse(input)
  if (!catalog || !port) {
    throw new Error('unsupported_contract')
  }
  const authorize = () =>
    resolveWorkspaceScope(plugin, query, catalog, check, authorizeWorkstreamRead)
  const resolved = await authorize()
  const result = await port.readState(resolved)
  confirmWorkspaceScope(resolved, await authorize())
  return executionSnapshotStateResult.parse(result)
}

/** Runs a bounded command inside an isolated workspace snapshot without mutating the source tree. */
export async function runScopedExecutionSnapshot(
  plugin: ValidDiscoveredPlugin,
  input: unknown,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  port: ExecutionSnapshotsPort | undefined,
  check: () => void,
  signal: AbortSignal,
  authorizeWorkstreamRead?: AuthorizeWorkstreamRead
): Promise<ExecutionSnapshotRunResult> {
  const request = executionSnapshotRunParams.parse(input)
  if (!catalog || !port) {
    throw new Error('unsupported_contract')
  }
  const authorize = () =>
    resolveWorkspaceScope(plugin, request, catalog, check, authorizeWorkstreamRead)
  const resolved = await authorize()
  const { scope: _scope, ...command } = request
  const result = await port.run(plugin.pluginKey, { ...command, ...resolved }, signal)
  confirmWorkspaceScope(resolved, await authorize())
  return executionSnapshotRunResult.parse(result)
}

export function dispatchScopedExecutionSnapshot(
  plugin: ValidDiscoveredPlugin,
  method: 'executionSnapshots.readState' | 'executionSnapshots.run',
  input: unknown,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  port: ExecutionSnapshotsPort | undefined,
  check: () => void,
  signal: AbortSignal,
  authorizeWorkstreamRead?: AuthorizeWorkstreamRead
) {
  return method === 'executionSnapshots.readState'
    ? readScopedExecutionState(plugin, input, catalog, port, check, authorizeWorkstreamRead)
    : runScopedExecutionSnapshot(
        plugin,
        input,
        catalog,
        port,
        check,
        signal,
        authorizeWorkstreamRead
      )
}
