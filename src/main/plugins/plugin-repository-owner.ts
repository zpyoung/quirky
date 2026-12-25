import { getDefaultBaseRefAsync } from '../git/repo-default-base-ref'
import { gitExecFileAsync } from '../git/runner'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { InspectRepository } from './plugin-repository-reviews'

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
        const base = await getDefaultBaseRefAsync(repo.path)
        if (!base) {
          return { state: 'unknown' }
        }
        return {
          state: 'base',
          baseRef: base.startsWith('origin/') ? base : `refs/heads/${base}`
        }
      }
      const git = async (args: string[]) =>
        (await gitExecFileAsync(args, { cwd: repo.path, timeout: 10000 })).stdout.trim()
      if (query.kind === 'head') {
        const head = await git(['rev-parse', '--verify', '--quiet', `refs/heads/${query.branch}`])
        return { state: 'head', head }
      }
      const base = query.baseRef
        .replace(/^refs\/(heads|remotes\/origin)\//, '')
        .replace(/^origin\//, '')
      const ref = query.baseRef.startsWith('refs/heads/')
        ? `refs/heads/${base}`
        : `refs/remotes/origin/${base}`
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
