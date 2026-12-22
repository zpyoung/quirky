import { hostQualifiedRepoSelector } from '../../runtime-repo-selector'
import type { ExecutionHostId } from '../../../../shared/execution-host'

export function gitHubRepoSelector(params: { repo: string; repoHostId?: ExecutionHostId }) {
  return hostQualifiedRepoSelector(params.repo, params.repoHostId)
}
