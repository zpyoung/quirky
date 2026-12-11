import { resolve as resolvePath } from 'node:path'
import { isPathInsideOrEqual } from '../shared/cross-platform-path'
import { isFloatingWorkspaceId } from '../shared/floating-workspace-worktree'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../shared/execution-host'
import { readOrchestrationCompatibilityEvidence } from '../shared/orchestration-compatibility-evidence'
import type { RuntimeWorktreeListResult, RuntimeWorktreeRecord } from '../shared/runtime-types'
import type { RuntimeClient } from './runtime-client'
import { RuntimeClientError } from './runtime/types'
import { getRepoIdFromWorktreeId, worktreeIdsEqual } from '../shared/worktree/id'

type CatalogRow = Pick<RuntimeWorktreeRecord, 'id' | 'path' | 'hostId'> & {
  identity?: { key: string }
}

/** The execution host this CLI process runs on: the SSH target its relay stamped, else this machine. */
export function getCallerExecutionHostId(
  env: Readonly<Record<string, string | undefined>> = process.env
): ExecutionHostId {
  const host = readOrchestrationCompatibilityEvidence(env)?.host
  return host?.kind === 'ssh' ? toSshExecutionHostId(host.targetId) : LOCAL_EXECUTION_HOST_ID
}

// Why: the catalog lists SSH hosts' worktrees too and two hosts can hold the same path, so an SSH
// caller may only take its own host's rows and a local caller none of an SSH host's. `runtime:*`
// rows in this runtime's catalog are checkouts it holds itself, and unstamped rows predate stamping.
function isOnCallerHost(row: CatalogRow, callerHostId: ExecutionHostId): boolean {
  const rowHostId = row.hostId ?? LOCAL_EXECUTION_HOST_ID
  return parseExecutionHostId(callerHostId)?.kind === 'ssh'
    ? rowHostId === callerHostId
    : parseExecutionHostId(rowHostId)?.kind !== 'ssh'
}

// Why: `id:` keeps repo inference and the runtime's scoped fast path; only a bare id that another
// host's row shares needs the exact identity, or the runtime would refuse it as ambiguous.
function toHostScopedSelector(row: CatalogRow, catalog: readonly CatalogRow[]): string {
  const sharedId = catalog.some((other) => other !== row && other.id === row.id)
  return sharedId && row.identity?.key ? `identity:${row.identity.key}` : `id:${row.id}`
}

/** A host-scoped selector plus the worktree id it names, which an `identity:` selector hides. */
export type HostScopedWorktreeSelection = {
  selector: string
  worktreeId: string
  hostId?: ExecutionHostId
  parentAmbiguous?: true
}

/** The caller host's innermost worktree enclosing `cwd`; undefined when none does. */
export function selectEnclosingWorktreeSelectionOnHost(
  catalog: readonly CatalogRow[],
  cwd: string,
  hostId: ExecutionHostId,
  createContext?: { inferRepo: boolean; callerWorktreeId?: string }
): HostScopedWorktreeSelection | undefined {
  const currentPath = resolvePath(cwd)
  let enclosing: CatalogRow | undefined
  let enclosingPathLength = -1
  let peers: CatalogRow[] | undefined
  for (const row of catalog) {
    if (!isOnCallerHost(row, hostId)) {
      continue
    }
    const rowPath = resolvePath(row.path)
    if (!isPathInsideOrEqual(rowPath, currentPath) || rowPath.length < enclosingPathLength) {
      continue
    }
    if (rowPath.length === enclosingPathLength) {
      if (createContext && enclosing) {
        peers ??= [enclosing]
        peers.push(row)
      }
      continue
    }
    peers = undefined
    enclosing = row
    enclosingPathLength = rowPath.length
  }
  if (peers) {
    const caller = createContext?.callerWorktreeId
    const match = caller ? peers.find((row) => worktreeIdsEqual(row.id, caller)) : undefined
    if (match) {
      enclosing = match
      peers = undefined
    } else if (
      createContext?.inferRepo &&
      new Set(
        peers.map(
          (row) => `${row.hostId ?? LOCAL_EXECUTION_HOST_ID}\0${getRepoIdFromWorktreeId(row.id)}`
        )
      ).size > 1
    ) {
      throw new RuntimeClientError(
        'selector_ambiguous',
        `More than one Quirky project contains ${currentPath}. Choose a project with --repo or --project.`
      )
    }
  }
  return enclosing
    ? {
        selector: toHostScopedSelector(enclosing, catalog),
        worktreeId: enclosing.id,
        ...(createContext && enclosing.hostId ? { hostId: enclosing.hostId } : {}),
        ...(peers && new Set(peers.map((row) => row.id)).size > 1
          ? { parentAmbiguous: true as const }
          : {})
      }
    : undefined
}

/** The caller host's innermost worktree enclosing `cwd`, as a selector; undefined when none does. */
export function selectEnclosingWorktreeOnHost(
  catalog: readonly CatalogRow[],
  cwd: string,
  hostId: ExecutionHostId
): string | undefined {
  return selectEnclosingWorktreeSelectionOnHost(catalog, cwd, hostId)?.selector
}

/** Scopes a pane's forwarded bare worktree id to the caller's host; undefined when it has none. */
export function selectWorktreeIdOnHost(
  catalog: readonly CatalogRow[],
  worktreeId: string,
  hostId: ExecutionHostId
): string | undefined {
  const match = catalog.find((row) => row.id === worktreeId && isOnCallerHost(row, hostId))
  return match ? toHostScopedSelector(match, catalog) : undefined
}

export function selectRecordedChatWorkspace(
  catalog: readonly CatalogRow[],
  worktreeId: string
): string | undefined {
  let onHost: CatalogRow | undefined
  let hostMatches = 0
  let matches = 0
  for (const row of catalog) {
    if (row.id !== worktreeId) {
      continue
    }
    matches += 1
    if (isOnCallerHost(row, LOCAL_EXECUTION_HOST_ID)) {
      onHost = row
      hostMatches += 1
    }
  }
  if (hostMatches !== 1 || !onHost) {
    return undefined
  }
  return matches === 1 ? `id:${onHost.id}` : onHost.identity && `identity:${onHost.identity.key}`
}

export function selectCallerTerminalWorkspace(
  catalog: readonly CatalogRow[],
  hostId: ExecutionHostId
): string | undefined {
  const worktreeId = process.env.QUIRKY_WORKTREE_ID
  const trimmed = worktreeId?.trim()
  if (isFloatingWorkspaceId(worktreeId)) {
    return undefined
  }
  if (worktreeId && trimmed && !trimmed.startsWith('folder:')) {
    const scoped = selectWorktreeIdOnHost(catalog, worktreeId, hostId)
    if (!scoped) {
      throw new RuntimeClientError(
        'selector_not_found',
        `This terminal's workspace ${worktreeId} is not listed by Quirky on this host. Run the command from a workspace directory or pass --worktree <selector> (or all) where the command accepts it.`
      )
    }
    return scoped
  }
  return [trimmed, process.env.QUIRKY_WORKSPACE_ID?.trim()].find((id) => id?.startsWith('folder:'))
}

/** Scopes a pane's forwarded bare `QUIRKY_WORKTREE_ID` to the caller's host before it is used. */
export async function resolveCallerPaneWorktreeSelector(
  worktreeId: string,
  client: RuntimeClient
): Promise<string | undefined> {
  const callerHostId = getCallerExecutionHostId()
  if (callerHostId === LOCAL_EXECUTION_HOST_ID) {
    return worktreeId
  }
  const worktrees = await client.call<RuntimeWorktreeListResult>('worktree.list', {
    limit: 10_000
  })
  return selectWorktreeIdOnHost(worktrees.result.worktrees, worktreeId, callerHostId)
}
