import {
  repositoryQuery,
  repositoryResult,
  type RepositoryQuery,
  type RepositoryResult
} from '../../shared/plugins/repository-reviews'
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
    const owner = identities.projects.find((p) => query.projectKey === `project:${p.id}`)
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
