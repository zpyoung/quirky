import { defineMethod } from '../core'
import { gitHubRepoSelector } from './github-repo-selector-param'
import { announceGitHubMutation } from './github-work-item-mutation-announcement'
import {
  CreateIssue,
  Issue,
  IssueComment,
  UpdateIssue
} from '../../../../shared/rpc-contract/github-issue-params'

export const GITHUB_ISSUE_METHODS = [
  defineMethod({
    name: 'github.issue',
    permission: 'workspace',
    params: Issue,
    handler: async (params, { runtime }) =>
      runtime.getRepoIssue(gitHubRepoSelector(params), params.number)
  }),
  defineMethod({
    name: 'github.createIssue',
    permission: 'workspace',
    params: CreateIssue,
    handler: async (params, { runtime }) => {
      const fields =
        params.labels !== undefined || params.assignees !== undefined
          ? { labels: params.labels, assignees: params.assignees }
          : undefined
      return fields
        ? runtime.createRepoIssue(gitHubRepoSelector(params), params.title, params.body, fields)
        : runtime.createRepoIssue(gitHubRepoSelector(params), params.title, params.body)
    }
  }),
  defineMethod({
    name: 'github.updateIssue',
    permission: 'workspace',
    params: UpdateIssue,
    handler: async (params, context) => {
      const repo = gitHubRepoSelector(params)
      const { number, updates, ownerRepo } = params
      return announceGitHubMutation(
        context,
        repo,
        { type: 'issue', number },
        ownerRepo
          ? await context.runtime.updateRepoIssue(repo, number, updates, ownerRepo)
          : await context.runtime.updateRepoIssue(repo, number, updates)
      )
    }
  }),
  defineMethod({
    name: 'github.addIssueComment',
    permission: 'workspace',
    params: IssueComment,
    handler: async (params, context) => {
      const repo = gitHubRepoSelector(params)
      const { number, body, type } = params
      const prRepo = params.prRepo ?? null
      return announceGitHubMutation(
        context,
        repo,
        { type: type ?? 'issue', number },
        type
          ? await context.runtime.addRepoIssueComment(repo, number, body, prRepo, type)
          : await context.runtime.addRepoIssueComment(repo, number, body, prRepo)
      )
    }
  })
]
