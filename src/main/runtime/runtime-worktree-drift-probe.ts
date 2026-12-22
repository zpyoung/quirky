import { getRepoRoutingConnectionId } from '../../shared/execution-host'
import type { Repo } from '../../shared/repo-types'
import { getBaseRefDefault, getRecentDriftSubjects, getRemoteDrift } from '../git/repo'
import type { RuntimeStore } from './runtime-store-contract'
import type { RemoteTrackingBase } from './runtime-remote-fetch-controller'
import type { ResolvedWorktree } from './runtime-worktree-path-identity'

const DRIFT_PROBE_SUBJECT_LIMIT = 5

export async function probeRuntimeWorktreeDrift(args: {
  selector: string
  store: RuntimeStore | null
  resolveWorktree: (selector: string) => Promise<ResolvedWorktree>
  resolveRemoteTrackingBase: (
    repoPath: string,
    baseBranch: string
  ) => Promise<RemoteTrackingBase | null>
  fetchRemote: (repoPath: string, remote: string) => Promise<void>
}): Promise<{ base: string; behind: number; recentSubjects: string[] } | null> {
  const worktree = await args.resolveWorktree(args.selector)
  if (!args.store) {
    return null
  }
  const repo = args.store.getRepos().find((candidate: Repo) => candidate.id === worktree.repoId)
  if (!repo || getRepoRoutingConnectionId(repo)) {
    return null
  }
  const meta = args.store.getWorktreeMeta(worktree.id)
  const base =
    meta?.baseRef ||
    meta?.sparseBaseRef ||
    repo.worktreeBaseRef ||
    (await getBaseRefDefault(repo.path))
  if (!base) {
    return null
  }
  const remoteTrackingBase = await args.resolveRemoteTrackingBase(repo.path, base)
  if (!remoteTrackingBase) {
    return null
  }
  await args.fetchRemote(repo.path, remoteTrackingBase.remote)
  const drift = await getRemoteDrift(worktree.path, 'HEAD', base)
  if (!drift) {
    return null
  }
  const recentSubjects =
    drift.behind > 0
      ? await getRecentDriftSubjects(worktree.path, 'HEAD', base, DRIFT_PROBE_SUBJECT_LIMIT)
      : []
  return { base, behind: drift.behind, recentSubjects }
}
