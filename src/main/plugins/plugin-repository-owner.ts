import { getDefaultBaseRefAsync } from '../git/repo-default-base-ref'
import { gitExecFileAsync } from '../git/runner'
import {
  hasWorktreeBaseCommitRef,
  resolveLocalWorktreeBaseRef
} from '../git/worktree-base-ref-probe'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { worktreeBaseRefFamily } from '../../shared/worktree/base-ref'
import type { Repo } from '../../shared/repo-types'
import type { InspectRepository } from './plugin-repository-reviews'

/** The full ref of the branch new worktrees start from; a pinned commit or tag is not one work can land in. */
async function repositoryBaseRef(repo: Repo): Promise<string | null> {
  const usableBranch = async (base: string | null | undefined): Promise<string | null> => {
    if (!base) {
      return null
    }
    const ref = await resolveLocalWorktreeBaseRef(repo.path, base)
    return worktreeBaseRefFamily(ref) && (await hasWorktreeBaseCommitRef(repo.path, ref))
      ? ref
      : null
  }
  return (
    (await usableBranch(repo.worktreeBaseRef?.trim())) ??
    (await usableBranch(await getDefaultBaseRefAsync(repo.path)))
  )
}

export function repositoryInspector(
  store: Pick<Store, 'getRepo'>,
  runtime: Pick<QuirkyRuntimeService, 'getHostedReviewForBranch'>
): InspectRepository {
  return async (query) => {
    const repo = store.getRepo(query.repoId)
    if (!repo) {
      return { state: 'unknown' }
    }
    try {
      if (query.kind === 'review') {
        const { known, branch, headCommit } = query
        const info = await runtime.getHostedReviewForBranch({
          repoSelector: `id:${repo.id}`,
          branch,
          currentHeadOid: headCommit,
          active: true,
          ...(known?.provider === 'github' ? { linkedGitHubPR: known.number } : {}),
          ...(known?.provider === 'gitlab' ? { linkedGitLabMR: known.number } : {})
        })
        if (!info || info.provider === 'unsupported') {
          return { state: known ? 'unknown' : 'none' }
        }
        const name =
          info.provider === 'github' && info.githubRepository
            ? `${info.githubRepository.owner}/${info.githubRepository.repo}`
            : info.gitlabProject?.path
        if (
          !name ||
          (known &&
            (known.provider !== info.provider ||
              known.number !== info.number ||
              known.repo.toLowerCase() !== name.toLowerCase()))
        ) {
          return { state: 'unknown' }
        }
        return {
          state: info.state,
          identity: { provider: info.provider, repo: name, number: info.number },
          headSha: info.headSha ?? null
        }
      }
      // Never read a remote path on this computer. Resolve only whole branch refs
      // and full commit IDs. The client cannot request an arbitrary revision or fetch.
      if (repo.connectionId) {
        return { state: 'unknown' }
      }
      if (query.kind === 'default-base') {
        const baseRef = await repositoryBaseRef(repo)
        return baseRef ? { state: 'base', baseRef } : { state: 'unknown' }
      }
      const git = async (args: string[]) =>
        (await gitExecFileAsync(args, { cwd: repo.path, timeout: 10000 })).stdout.trim()
      if (query.kind === 'head') {
        const head = await git(['rev-parse', '--verify', '--quiet', `refs/heads/${query.branch}`])
        return { state: 'head', head }
      }
      const ref = /^refs\/(heads|remotes)\//.test(query.baseRef)
        ? query.baseRef
        : `refs/remotes/origin/${query.baseRef.replace(/^origin\//, '')}`
      await git(['merge-base', '--is-ancestor', query.commit, ref])
      return { state: 'yes' }
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 1) {
        if (query.kind === 'head') {
          return { state: 'missing' }
        }
        if (query.kind === 'contains') {
          return { state: 'no' }
        }
      }
      return { state: 'unknown' }
    }
  }
}
