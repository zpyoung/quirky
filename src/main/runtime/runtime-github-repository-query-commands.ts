import type { ListWorkItemsResult } from '../../shared/github/work-item-types'
import type { GitHubOwnerRepo } from '../../shared/github/pull-request-types'
import type { Repo } from '../../shared/repo-types'
import type { LocalProjectGhExecOptions } from '../project-runtime-git-options'
import {
  countWorkItems,
  getWorkItem,
  getWorkItemByOwnerRepo,
  listAssignableUsers,
  listIssues,
  listLabels,
  listWorkItems,
  type MainWorkItem
} from '../github/client'
import {
  listGhAccountBindingInventory,
  validateGhAccountBinding
} from '../github/gh-account-binding-inventory'
import { getRateLimit } from '../github/rate-limit'
import { resolveGhAccountRequiredHost } from '../github/account-binding-required-host'
import { getWorkItemDetails } from '../github/work-item-details'
import { getRepoRoutingConnectionId } from '../../shared/execution-host'
import type { RuntimeRepoSelector } from './runtime-repo-selector'

type LocalGitArgs = [] | [LocalProjectGhExecOptions]

type RuntimeGitHubRepositoryQueryCommandsDeps = {
  resolveRepo: (selector: RuntimeRepoSelector) => Promise<Repo>
  getLocalGitArgs: (repo: Repo) => LocalGitArgs
}

export class RuntimeGitHubRepositoryQueryCommands {
  constructor(private readonly deps: RuntimeGitHubRepositoryQueryCommandsDeps) {}

  async listRepoWorkItems(
    repoSelector: RuntimeRepoSelector,
    limit?: number,
    query?: string,
    page?: number,
    noCache?: boolean
  ): Promise<ListWorkItemsResult<MainWorkItem>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    return listWorkItems(
      repo.path,
      limit,
      query,
      page,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      noCache,
      ...this.deps.getLocalGitArgs(repo)
    )
  }

  async listRepoIssues(
    repoSelector: RuntimeRepoSelector,
    limit?: number
  ): Promise<Awaited<ReturnType<typeof listIssues>>['items']> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const result = await listIssues(
      repo.path,
      limit,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      ...this.deps.getLocalGitArgs(repo)
    )
    return result.items
  }

  async getRepoWorkItem(
    repoSelector: RuntimeRepoSelector,
    number: number,
    type?: 'issue' | 'pr'
  ): Promise<Awaited<ReturnType<typeof getWorkItem>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    return getWorkItem(
      repo.path,
      number,
      type,
      getRepoRoutingConnectionId(repo),
      this.deps.getLocalGitArgs(repo)[0] ?? {},
      repo.issueSourcePreference
    )
  }

  async getRepoWorkItemByOwnerRepo(
    repoSelector: RuntimeRepoSelector,
    ownerRepo: { owner: string; repo: string; host?: string },
    number: number,
    type: 'issue' | 'pr'
  ): Promise<Awaited<ReturnType<typeof getWorkItemByOwnerRepo>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    return getWorkItemByOwnerRepo(
      repo.path,
      ownerRepo,
      number,
      type,
      getRepoRoutingConnectionId(repo),
      ...this.deps.getLocalGitArgs(repo)
    )
  }

  async getRepoWorkItemDetails(
    repoSelector: RuntimeRepoSelector,
    number: number,
    type?: 'issue' | 'pr',
    userRefresh?: boolean,
    ownerRepo?: GitHubOwnerRepo
  ): Promise<Awaited<ReturnType<typeof getWorkItemDetails>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    return getWorkItemDetails(
      repo.path,
      number,
      type,
      getRepoRoutingConnectionId(repo),
      this.deps.getLocalGitArgs(repo)[0] ?? {},
      repo.issueSourcePreference,
      ...(userRefresh ? ([ownerRepo, true] as const) : ownerRepo ? ([ownerRepo] as const) : [])
    )
  }

  async countRepoWorkItems(repoSelector: RuntimeRepoSelector, query?: string): Promise<number> {
    const repo = await this.deps.resolveRepo(repoSelector)
    return countWorkItems(
      repo.path,
      query,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      ...this.deps.getLocalGitArgs(repo)
    )
  }

  async listRepoLabels(
    repoSelector: RuntimeRepoSelector,
    ownerRepo?: GitHubOwnerRepo
  ): Promise<Awaited<ReturnType<typeof listLabels>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    if (ownerRepo) {
      return listLabels(
        repo.path,
        repo.issueSourcePreference,
        getRepoRoutingConnectionId(repo),
        this.deps.getLocalGitArgs(repo)[0],
        ownerRepo
      )
    }
    return listLabels(
      repo.path,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      ...this.deps.getLocalGitArgs(repo)
    )
  }

  async listRepoAssignableUsers(
    repoSelector: RuntimeRepoSelector,
    ownerRepo?: GitHubOwnerRepo
  ): Promise<Awaited<ReturnType<typeof listAssignableUsers>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    if (ownerRepo) {
      return listAssignableUsers(
        repo.path,
        repo.issueSourcePreference,
        getRepoRoutingConnectionId(repo),
        this.deps.getLocalGitArgs(repo)[0],
        ownerRepo
      )
    }
    return listAssignableUsers(
      repo.path,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      ...this.deps.getLocalGitArgs(repo)
    )
  }

  getGitHubRateLimit(options?: {
    force?: boolean
  }): Promise<Awaited<ReturnType<typeof getRateLimit>>> {
    return getRateLimit(options)
  }

  async listGitHubBindableAccounts(
    repoSelector: RuntimeRepoSelector,
    options?: { refreshCapability?: boolean }
  ): Promise<Awaited<ReturnType<typeof listGhAccountBindingInventory>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const localGitOptions = this.deps.getLocalGitArgs(repo)[0] ?? {}
    const requiredHost = await resolveGhAccountRequiredHost(repo, localGitOptions)
    return listGhAccountBindingInventory(localGitOptions, {
      refreshCapability: options?.refreshCapability === true,
      ...(requiredHost ? { requiredHost } : {})
    })
  }

  async validateGitHubAccountBinding(
    repoSelector: RuntimeRepoSelector,
    binding: { host: string; user: string }
  ): Promise<Awaited<ReturnType<typeof validateGhAccountBinding>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const localGitOptions = this.deps.getLocalGitArgs(repo)[0] ?? {}
    const requiredHost = await resolveGhAccountRequiredHost(repo, localGitOptions)
    return validateGhAccountBinding(binding, localGitOptions, requiredHost ? { requiredHost } : {})
  }
}
