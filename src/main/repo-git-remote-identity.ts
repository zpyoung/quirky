import {
  getSshTargetIdForExecutionHost,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../shared/execution-host'
import type { Repo } from '../shared/repo-types'
import { deriveGitRemoteIdentity, type GitRemoteIdentity } from '../shared/git-remote-identity'
import { deriveRepositoryHomepages, type RepositoryHomepage } from '../shared/repository-homepages'
import { quotePosixShell } from '../shared/shell-argument-quoting'
import { gitExecFileAsync } from './git/runner'
import { resolveGitRouteForHost } from './providers/execution-host-provider-dispatch'
import { getSshConnectionGeneration } from './ssh/connection/ssh-connection-generation'
import { execCommand } from './ssh/remote-exec/remote-exec-command'
import {
  getSshConnectionManager,
  getSshTargetRegistryStore
} from './ssh/targets/ssh-target-registry'

// Why: the runner only arms its kill timer when a timeout is passed, so an unbounded local probe
// never settles on a hung NFS/SMB cwd (the path walk blocks).
// Matches the background local-git-read budget in git/git-username.ts; a probe cut off early just
// reports `unavailable` and retries on the enrichment TTL.
const LOCAL_PROBE_TIMEOUT_MS = 5000

export type GitRemoteIdentityProbeOptions = {
  signal?: AbortSignal
  timeoutMs?: number
}

/** `no-remote` means local git answered with no usable identity; `homepages-only` means
 * direct SSH answered without probing identity. `unavailable` says nothing about the repo. */
export type GitRemoteIdentityProbe =
  | { status: 'resolved'; identity: GitRemoteIdentity; repositoryHomepages: RepositoryHomepage[] }
  | { status: 'no-remote'; repositoryHomepages: RepositoryHomepage[] }
  | { status: 'homepages-only'; repositoryHomepages: RepositoryHomepage[] }
  | { status: 'unavailable' }

/** Runs a read-only git command in `repoPath` on the host that owns it, bounded by the probe
 *  timeouts. Resolves null when this process has no route to that host's git; throws on git errors. */
export async function runGitProbeOnHost(
  args: string[],
  repoPath: string,
  executionHostId: ExecutionHostId,
  options: GitRemoteIdentityProbeOptions = {}
): Promise<{ stdout: string } | null> {
  // Generic Git probes are local-only; the catalog's read-only SSH probe is separately fenced.
  if (resolveGitRouteForHost(executionHostId).kind !== 'local') {
    return null
  }
  return gitExecFileAsync(args, {
    cwd: repoPath,
    timeout: options.timeoutMs ?? LOCAL_PROBE_TIMEOUT_MS,
    signal: options.signal
  })
}

async function readSshGitRemotes(
  repoPath: string,
  targetId: string,
  options: GitRemoteIdentityProbeOptions
): Promise<string | null> {
  const target = getSshTargetRegistryStore()?.getTarget(targetId)
  const connection = getSshConnectionManager()?.getConnection(targetId)
  // A managed server publishes its own catalog; its transport is not direct SSH authority.
  if (
    !target ||
    target.quirkydFence ||
    target.quirkydProvisioning ||
    !connection ||
    connection.getState().status !== 'connected' ||
    connection.getTarget().generation !== target.generation
  ) {
    return null
  }

  const generation = getSshConnectionGeneration(targetId)
  const targetGeneration = target.generation
  const stdout = await execCommand(connection, `git -C ${quotePosixShell(repoPath)} remote -v`, {
    timeoutMs: options.timeoutMs ?? LOCAL_PROBE_TIMEOUT_MS,
    signal: options.signal
  })
  const currentTarget = getSshTargetRegistryStore()?.getTarget(targetId)
  return currentTarget &&
    !currentTarget.quirkydFence &&
    !currentTarget.quirkydProvisioning &&
    currentTarget.generation === targetGeneration &&
    getSshConnectionManager()?.getConnection(targetId) === connection &&
    getSshConnectionGeneration(targetId) === generation &&
    connection.getState().status === 'connected'
    ? stdout
    : null
}

export async function probeGitRemoteIdentity(
  repoPath: string,
  executionHostId: ExecutionHostId,
  options: GitRemoteIdentityProbeOptions = {}
): Promise<GitRemoteIdentityProbe> {
  try {
    // Inside the try on purpose: an id naming no host must land on `unavailable` like every other
    // probe that never reached git. It must never become the local answer for a remote path.
    const targetId = getSshTargetIdForExecutionHost(executionHostId)
    const stdout = targetId
      ? await readSshGitRemotes(repoPath, targetId, options)
      : (await runGitProbeOnHost(['remote', '-v'], repoPath, executionHostId, options))?.stdout
    if (stdout == null) {
      return { status: 'unavailable' }
    }
    const repositoryHomepages = deriveRepositoryHomepages(stdout)
    // The direct SSH route is only for the shortcut. The identity also carries the raw clone URL,
    // which can contain credentials and must not enter this process's catalog from that host.
    if (targetId) {
      return { status: 'homepages-only', repositoryHomepages }
    }
    const identity = deriveGitRemoteIdentity(stdout)
    return identity
      ? { status: 'resolved', identity, repositoryHomepages }
      : { status: 'no-remote', repositoryHomepages }
  } catch {
    // Repo creation must not fail because a best-effort remote probe failed. A timeout or an abort
    // lands here too, and must stay `unavailable`: only `no-remote` may clear a resolved identity.
    return { status: 'unavailable' }
  }
}

export async function detectGitRemoteIdentity(
  repoPath: string,
  executionHostId: ExecutionHostId,
  options: GitRemoteIdentityProbeOptions = {}
): Promise<GitRemoteIdentity | null> {
  if (parseExecutionHostId(executionHostId)?.kind !== 'local') {
    return null
  }
  const probe = await probeGitRemoteIdentity(repoPath, executionHostId, options)
  return probe.status === 'resolved' ? probe.identity : null
}

/** A registered folder's remote as git reports it now; the stored answer only when git is unreachable. */
export async function readCurrentGitRemoteIdentity(
  repo: Pick<Repo, 'path' | 'kind' | 'gitRemoteIdentity'>
): Promise<Pick<Repo, 'gitRemoteIdentity'>> {
  if (repo.kind === 'folder') {
    return { gitRemoteIdentity: null }
  }
  // Local on purpose: both setup paths register and read the folder in this process.
  const probe = await probeGitRemoteIdentity(repo.path, LOCAL_EXECUTION_HOST_ID)
  if (probe.status === 'resolved') {
    return { gitRemoteIdentity: probe.identity }
  }
  return { gitRemoteIdentity: probe.status === 'no-remote' ? null : repo.gitRemoteIdentity }
}
