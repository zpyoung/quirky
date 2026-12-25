import { getRepoRoutingConnectionId, LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { resolveConfiguredGitPushTarget } from '../../shared/git-push-target-resolution'
import { readObjectiveRemoteBranchHead } from '../fork-heimdall-objective/landing-git-state'
import { gitExecFileAsync } from '../git/runner'
import type { Store } from '../persistence'
import { getForgeProviderForRepository } from '../source-control/forge-provider'
import { gitHubChecks } from './plugin-check-github'
import { gitLabChecks } from './plugin-check-gitlab'
import type { CheckRunsPort } from './plugin-check-reconciler'
import { unsupportedCheck } from './plugin-check-providers'
import type { ExecutionSnapshotsPort } from './plugin-execution-snapshots'

const GIT_TIMEOUT_MS = 30_000

/** The branch head on the remote it pushes to; null when no such branch is there. */
async function readPublishedHead(cwd: string, branch: string): Promise<string | null> {
  const git = (args: string[]) =>
    gitExecFileAsync(args, { cwd, timeout: GIT_TIMEOUT_MS, admissionTier: 'background' })
  const target = await resolveConfiguredGitPushTarget(git)
  const remote = (target.kind === 'rejected' ? null : target.remote) ?? 'origin'
  if (remote === 'origin' && !(await git(['remote'])).stdout.split('\n').includes('origin')) {
    return null
  }
  // A bare `HEAD` refspec pushes to the branch's own name.
  const pushed = target.kind === 'target' ? target.refspec.split(':')[1] : undefined
  return (await readObjectiveRemoteBranchHead(git, remote, pushed ?? branch)) || null
}

export function checkRunsOwner(
  store: Pick<Store, 'getRepo'>,
  runtime: { showTerminalWorkspaceLaunchScope(selector: string): Promise<{ path: string }> },
  snapshots: Pick<ExecutionSnapshotsPort, 'readState'>
): CheckRunsPort {
  const localRepo = (repoId: string) => {
    const repo = store.getRepo(repoId)
    return repo && !getRepoRoutingConnectionId(repo) ? repo : null
  }
  return {
    async readWorkspace(query) {
      const state = await snapshots.readState(query)
      if (state.state !== 'git') {
        return state.state === 'folder'
          ? { state: 'folder' }
          : { state: 'unavailable', reason: state.reason }
      }
      if (!state.headOid) {
        return { state: 'unavailable', reason: 'revision_unknown' }
      }
      try {
        const { path } = await runtime.showTerminalWorkspaceLaunchScope(
          `id:${query.workspaceId.slice('worktree:'.length)}`
        )
        return {
          state: 'git',
          head: state.headOid,
          clean: !state.dirty,
          published: state.branch ? await readPublishedHead(path, state.branch) : null
        }
      } catch {
        return { state: 'unavailable', reason: 'published_head_unreadable' }
      }
    },
    async findCheck(repoId, query) {
      const repo = localRepo(repoId)
      if (!repo) {
        return unsupportedCheck('remote_workspace')
      }
      const provider = await getForgeProviderForRepository({
        repoPath: repo.path,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      })
      switch (provider?.id) {
        case 'github':
          return gitHubChecks.findCheck(repo, query)
        case 'gitlab':
          return gitLabChecks.findCheck(repo, query)
        case undefined:
          return unsupportedCheck('provider_unsupported')
      }
    },
    async readRun(run) {
      const repo = localRepo(run.repoId)
      if (!repo) {
        return { state: 'unavailable', reason: 'repository_not_found' }
      }
      const provider = run.provider === 'github-actions' ? gitHubChecks : gitLabChecks
      return { state: 'read', checks: await provider.readRun(repo, run) }
    }
  }
}
