import {
  repositoryQuery,
  repositoryResult,
  type RepositoryQuery,
  type RepositoryResult
} from '../../shared/plugins/repository-reviews'
import { gitExecFileAsync } from '../git/runner'
import type { Store } from '../persistence'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { ProjectIdentities } from './plugin-project-scopes'

export type InspectRepository = (query: RepositoryQuery) => Promise<RepositoryResult>

export async function inspectScopedRepository(
  plugin: ValidDiscoveredPlugin,
  input: unknown,
  catalog: (() => Promise<ProjectIdentities>) | undefined,
  inspect: InspectRepository | undefined,
  check: () => void
) {
  const query = repositoryQuery.parse(input)
  if (
    !catalog ||
    !inspect ||
    !plugin.manifest.requires?.repositoryReviews ||
    !plugin.manifest.requires.projects ||
    !plugin.manifest.requires.invocation ||
    !plugin.manifest.capabilities.some((c) => c.kind === 'projects:read') ||
    !plugin.manifest.capabilities.some((c) => c.kind === 'pullRequests:read') ||
    !plugin.projectScopes?.includes(query.projectKey)
  ) {
    throw new Error('scope_denied')
  }
  const verify = async () => {
    const identities = await catalog()
    check()
    const owner = identities.projects.find((p) => query.projectKey === 'project:' + p.id)
    if (
      !owner?.sourceRepoIds.includes(query.repoId) ||
      !identities.repos.some((r) => r.id === query.repoId)
    ) {
      throw new Error('scope_denied')
    }
  }
  await verify()
  const result = await inspect(query)
  await verify()
  return repositoryResult.parse(result)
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
          repoSelector: 'id:' + repo.id,
          branch,
          currentHeadOid: headCommit,
          ...(known?.provider === 'github' ? { linkedGitHubPR: known.number } : {}),
          ...(known?.provider === 'gitlab' ? { linkedGitLabMR: known.number } : {})
        })
        if (!info || info.provider === 'unsupported') {
          return { state: known ? 'unknown' : 'none' }
        }
        const name =
          info.provider === 'github' && info.githubRepository
            ? info.githubRepository.owner + '/' + info.githubRepository.repo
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
      const git = async (args: string[]) =>
        (await gitExecFileAsync(args, { cwd: repo.path, timeout: 10000 })).stdout.trim()
      if (query.kind === 'head') {
        const head = await git(['rev-parse', '--verify', '--quiet', 'refs/heads/' + query.branch])
        return { state: 'head', head }
      }
      const base = query.baseRef
        .replace(/^refs\/(heads|remotes\/origin)\//, '')
        .replace(/^origin\//, '')
      const ref = query.baseRef.startsWith('refs/heads/')
        ? 'refs/heads/' + base
        : 'refs/remotes/origin/' + base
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
