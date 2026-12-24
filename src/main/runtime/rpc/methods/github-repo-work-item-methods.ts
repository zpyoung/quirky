import { defineMethod } from '../core'
import { gitHubRepoSelector } from './github-repo-selector-param'
import { GitHubRepoSelector } from '../../../../shared/rpc-contract/github-repo-target-params'
import {
  IssuesList,
  RateLimit,
  RepoMetadata,
  WorkItem,
  WorkItemByOwnerRepo,
  WorkItemDetails,
  WorkItemsCount,
  WorkItemsList
} from '../../../../shared/rpc-contract/github-repo-work-item-params'

export const GITHUB_REPO_WORK_ITEM_METHODS = [
  defineMethod({
    name: 'github.repoSlug',
    permission: 'workspace',
    params: GitHubRepoSelector,
    handler: async (params, { runtime }) => runtime.getRepoSlug(gitHubRepoSelector(params))
  }),
  defineMethod({
    name: 'github.repoUpstream',
    permission: 'workspace',
    params: GitHubRepoSelector,
    handler: async (params, { runtime }) => runtime.getRepoUpstream(gitHubRepoSelector(params))
  }),
  defineMethod({
    name: 'github.rateLimit',
    permission: 'workspace',
    params: RateLimit,
    handler: async (params, { runtime }) => runtime.getGitHubRateLimit(params)
  }),
  defineMethod({
    name: 'github.listWorkItems',
    permission: 'workspace',
    params: WorkItemsList,
    handler: async (params, { runtime }) =>
      runtime.listRepoWorkItems(
        gitHubRepoSelector(params),
        params.limit,
        params.query,
        params.page,
        params.noCache
      )
  }),
  defineMethod({
    name: 'github.listIssues',
    permission: 'workspace',
    params: IssuesList,
    handler: async (params, { runtime }) =>
      runtime.listRepoIssues(gitHubRepoSelector(params), params.limit)
  }),
  defineMethod({
    name: 'github.countWorkItems',
    permission: 'workspace',
    params: WorkItemsCount,
    handler: async (params, { runtime }) =>
      runtime.countRepoWorkItems(gitHubRepoSelector(params), params.query)
  }),
  defineMethod({
    name: 'github.listLabels',
    permission: 'workspace',
    params: RepoMetadata,
    handler: async (params, { runtime }) =>
      params.ownerRepo
        ? runtime.listRepoLabels(gitHubRepoSelector(params), params.ownerRepo)
        : runtime.listRepoLabels(gitHubRepoSelector(params))
  }),
  defineMethod({
    name: 'github.listAssignableUsers',
    permission: 'workspace',
    params: RepoMetadata,
    handler: async (params, { runtime }) =>
      params.ownerRepo
        ? runtime.listRepoAssignableUsers(gitHubRepoSelector(params), params.ownerRepo)
        : runtime.listRepoAssignableUsers(gitHubRepoSelector(params))
  }),
  defineMethod({
    name: 'github.workItem',
    permission: 'workspace',
    params: WorkItem,
    handler: async (params, { runtime }) =>
      runtime.getRepoWorkItem(gitHubRepoSelector(params), params.number, params.type)
  }),
  defineMethod({
    name: 'github.workItemByOwnerRepo',
    permission: 'workspace',
    params: WorkItemByOwnerRepo,
    handler: async (params, { runtime }) =>
      runtime.getRepoWorkItemByOwnerRepo(
        gitHubRepoSelector(params),
        {
          owner: params.owner,
          repo: params.ownerRepo,
          ...(params.host ? { host: params.host } : {})
        },
        params.number,
        params.type
      )
  }),
  defineMethod({
    name: 'github.workItemDetails',
    permission: 'workspace',
    params: WorkItemDetails,
    handler: async (params, { runtime }) => {
      const repo = gitHubRepoSelector(params)
      const { number, type, userRefresh, ownerRepo } = params
      if (ownerRepo) {
        return runtime.getRepoWorkItemDetails(repo, number, type, userRefresh, ownerRepo)
      }
      return userRefresh
        ? runtime.getRepoWorkItemDetails(repo, number, type, true)
        : runtime.getRepoWorkItemDetails(repo, number, type)
    }
  })
]
