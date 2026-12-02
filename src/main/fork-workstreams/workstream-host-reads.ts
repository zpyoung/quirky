import { z } from 'zod'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../shared/execution-host'
import { normalizeRepoIdentity } from '../../shared/fork-workstreams/workstream-branch-allocation'
import { isFolderRepo } from '../../shared/repo-kind'
import type { Repo } from '../../shared/repo-types'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { gitExecFileAsync } from '../git/runner'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'

const PEER_READ_TIMEOUT_MS = 15_000

type WorktreeListing = { authoritative: boolean; worktrees: readonly { id: string }[] }

/** The slice of the runtime a host read needs, so it can be exercised without one. */
export type HostReadRuntime = {
  listRepos(): Repo[]
  listDetectedManagedWorktrees(
    repoSelector: string,
    connectionId?: string
  ): Promise<WorktreeListing>
  resolveOrchestrationWorkerServer(selector: string): {
    environmentId: string
    pairingRevision?: number
  }
  callOrchestrationWorkerServer: QuirkyRuntimeService['callOrchestrationWorkerServer']
}

type HostRepo = { hostId: string; repoId: string }

const peerRepoShow = z.object({
  repo: z.object({
    kind: z.string().optional(),
    gitRemoteIdentity: z.object({ remoteName: z.string(), remoteUrl: z.string() }).nullish()
  })
})
const peerFolderListing = z.object({ folderWorkspaces: z.array(z.object({ id: z.string() })) })
const peerWorktreeListing = z.object({
  authoritative: z.boolean(),
  worktrees: z.array(z.object({ id: z.string() }))
})

async function readLocalOriginUrl(repoPath: string): Promise<string | null> {
  try {
    const { stdout } = await gitExecFileAsync(['remote', 'get-url', 'origin'], { cwd: repoPath })
    return stdout.trim() || null
  } catch {
    return null
  }
}

function repoOnHost(runtime: HostReadRuntime, target: HostRepo): Repo | null {
  const matches = runtime
    .listRepos()
    .filter((repo) => repo.id === target.repoId && getRepoExecutionHostId(repo) === target.hostId)
  return matches.length === 1 ? matches[0] : null
}

/** A call on a `runtime:` host goes to that peer, pinned to the pairing this runtime resolved. */
export async function callPeer(
  runtime: Pick<
    HostReadRuntime,
    'resolveOrchestrationWorkerServer' | 'callOrchestrationWorkerServer'
  >,
  environmentId: string,
  method: string,
  params: unknown,
  timeoutMs: number = PEER_READ_TIMEOUT_MS
): Promise<unknown> {
  const server = runtime.resolveOrchestrationWorkerServer(environmentId)
  return runtime.callOrchestrationWorkerServer(
    server.environmentId,
    method,
    params,
    timeoutMs,
    undefined,
    { expectedEnvironmentPairingRevision: server.pairingRevision }
  )
}

/** The `origin` URL of a repo on its owning host, or null when it has none or the host cannot say. */
async function readOriginUrl(runtime: HostReadRuntime, target: HostRepo): Promise<string | null> {
  const host = parseExecutionHostId(target.hostId)
  if (host?.kind === 'runtime') {
    try {
      const { repo } = peerRepoShow.parse(
        await callPeer(runtime, host.environmentId, 'repo.show', { repo: `id:${target.repoId}` })
      )
      return repo.kind !== 'folder' && repo.gitRemoteIdentity?.remoteName === 'origin'
        ? repo.gitRemoteIdentity.remoteUrl
        : null
    } catch {
      return null
    }
  }
  const repo = repoOnHost(runtime, target)
  if (!repo || isFolderRepo(repo)) {
    return null
  }
  if (host?.kind === 'local') {
    return readLocalOriginUrl(repo.path)
  }
  // an SSH host runs its own git, so only the origin it recorded on the repo row is readable here
  const recorded = repo.gitRemoteIdentity
  return recorded?.remoteName === 'origin' ? recorded.remoteUrl : null
}

/** The repo's shared identity across hosts, from its origin remote; host-scoped when it has none. */
export async function repoIdentityOnHost(
  runtime: HostReadRuntime,
  target: HostRepo
): Promise<string> {
  return normalizeRepoIdentity({
    remoteUrl: await readOriginUrl(runtime, target),
    repoId: target.repoId,
    hostId: target.hostId
  })
}

/**
 * Whether a worktree is still on a host other than this machine. `'unverified'` when the host
 * could not answer authoritatively, so a transient outage never reads as "gone".
 */
export async function remoteWorktreeExists(
  runtime: HostReadRuntime,
  member: { hostId: string; workspaceKey: string }
): Promise<boolean | 'unverified'> {
  const scope = parseWorkspaceKey(member.workspaceKey)
  const repoId = scope?.type === 'worktree' ? getRepoIdFromWorktreeId(scope.worktreeId) : null
  if (scope?.type !== 'worktree' || !repoId) {
    return 'unverified'
  }
  try {
    const host = parseExecutionHostId(member.hostId)
    let listing: WorktreeListing
    if (host?.kind === 'runtime') {
      listing = peerWorktreeListing.parse(
        await callPeer(runtime, host.environmentId, 'worktree.detectedList', {
          repo: `id:${repoId}`
        })
      )
    } else {
      const repo = repoOnHost(runtime, { hostId: member.hostId, repoId })
      if (!repo || member.hostId === LOCAL_EXECUTION_HOST_ID) {
        return 'unverified'
      }
      listing = await runtime.listDetectedManagedWorktrees(
        `id:${repo.id}`,
        getRepoSshConnectionId(repo) ?? undefined
      )
    }
    return listing.authoritative
      ? listing.worktrees.some((worktree) => worktree.id === scope.worktreeId)
      : 'unverified'
  } catch {
    return 'unverified'
  }
}

/**
 * Whether a folder workspace is still on its paired runtime. `'unverified'` when that runtime
 * could not answer, so a transient outage never reads as "gone".
 */
export async function remoteFolderExists(
  runtime: HostReadRuntime,
  member: { hostId: string; workspaceKey: string }
): Promise<boolean | 'unverified'> {
  const scope = parseWorkspaceKey(member.workspaceKey)
  const host = parseExecutionHostId(member.hostId)
  if (scope?.type !== 'folder' || host?.kind !== 'runtime') {
    return 'unverified'
  }
  try {
    const { folderWorkspaces } = peerFolderListing.parse(
      await callPeer(runtime, host.environmentId, 'folderWorkspace.list', {})
    )
    return folderWorkspaces.some((folder) => folder.id === scope.folderWorkspaceId)
  } catch {
    return 'unverified'
  }
}
