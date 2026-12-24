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
  check: () => void,
  authorizeWorkstream?: (query: RepositoryQuery) => Promise<RepositoryQuery>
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
    check()
    let resolved = query
    if (query.scope) {
      try {
        if (!authorizeWorkstream) {
          throw new Error('scope_denied')
        }
        resolved = await authorizeWorkstream(query)
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'scope_denied') {
          throw error
        }
      }
    }
    const identities = await catalog()
    check()
    const owner = identities.projects.find((p) => resolved.projectKey === `project:${p.id}`)
    if (
      !plugin.projectScopes?.includes(resolved.projectKey) ||
      !owner?.sourceRepoIds.includes(resolved.repoId) ||
      !identities.repos.some((r) => r.id === resolved.repoId)
    ) {
      throw new Error('scope_denied')
    }
    const { scope: _scope, ...ordinary } = resolved
    return ordinary
  }
  const resolved = await verify()
  const result = await inspect(resolved)
  const confirmed = await verify()
  if (confirmed.projectKey !== resolved.projectKey || confirmed.repoId !== resolved.repoId) {
    throw new Error('scope_denied')
  }
  return repositoryResult.parse(result)
}
