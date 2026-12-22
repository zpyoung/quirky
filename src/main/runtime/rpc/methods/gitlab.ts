import { defineMethod } from '../core'
import { hostQualifiedRepoSelector } from '../../runtime-repo-selector'
import type { ExecutionHostId } from '../../../../shared/execution-host'
import { normalizeGitLabIssueListArgs } from '../../../gitlab/gitlab-preload-args'
import { toGitLabJobLogExcerptResult } from '../../../../shared/gitlab-job-log-excerpt'
import {
  AddIssueComment,
  AddMRComment,
  AddMRInlineComment,
  CreateIssue,
  EmptyParams,
  GitLabRateLimit,
  IssuesList,
  JobTrace,
  MergeMr,
  MergeRequestsList,
  RepoSelector,
  ResolveMRDiscussion,
  RetryJob,
  UpdateIssue,
  UpdateMr,
  UpdateMrReviewers,
  UpdateMrState,
  WorkItemByPath,
  WorkItemDetails,
  WorkItemsList
} from '../../../../shared/rpc-contract/gitlab-params'

function gitLabRepoSelector(params: { repo: string; repoHostId?: ExecutionHostId }) {
  return hostQualifiedRepoSelector(params.repo, params.repoHostId)
}

export const GITLAB_METHODS = [
  defineMethod({
    name: 'gitlab.listMRs',
    permission: 'workspace',
    params: MergeRequestsList,
    handler: async (params, { runtime }) =>
      runtime.listGitLabRepoMRs(
        gitLabRepoSelector(params),
        params.state,
        params.page,
        params.perPage,
        params.query,
        params.involvement
      )
  }),
  defineMethod({
    name: 'gitlab.listWorkItems',
    permission: 'workspace',
    params: WorkItemsList,
    handler: async (params, { runtime }) =>
      runtime.listGitLabRepoWorkItems(
        gitLabRepoSelector(params),
        params.state,
        params.page,
        params.perPage,
        params.query
      )
  }),
  defineMethod({
    name: 'gitlab.listIssues',
    permission: 'workspace',
    params: IssuesList,
    handler: async (params, { runtime }) => {
      const normalized = normalizeGitLabIssueListArgs(params)
      return runtime.listGitLabRepoIssues(
        gitLabRepoSelector(params),
        normalized.state,
        normalized.assignee,
        normalized.limit,
        normalized.page
      )
    }
  }),
  defineMethod({
    name: 'gitlab.todos',
    permission: 'workspace',
    params: RepoSelector,
    handler: async (params, { runtime }) => runtime.listGitLabRepoTodos(gitLabRepoSelector(params))
  }),
  defineMethod({
    name: 'gitlab.diagnoseAuth',
    permission: 'workspace',
    params: EmptyParams,
    handler: async (_params, { runtime }) => runtime.diagnoseGitLabAuth()
  }),
  defineMethod({
    name: 'gitlab.rateLimit',
    permission: 'workspace',
    params: GitLabRateLimit,
    handler: async (params, { runtime }) => runtime.getGitLabRateLimit(params)
  }),
  defineMethod({
    name: 'gitlab.listLabels',
    permission: 'workspace',
    params: RepoSelector,
    handler: async (params, { runtime }) => runtime.listGitLabRepoLabels(gitLabRepoSelector(params))
  }),
  defineMethod({
    name: 'gitlab.listAssignableUsers',
    permission: 'workspace',
    params: RepoSelector,
    handler: async (params, { runtime }) =>
      runtime.listGitLabRepoAssignableUsers(gitLabRepoSelector(params))
  }),
  defineMethod({
    name: 'gitlab.createIssue',
    permission: 'workspace',
    params: CreateIssue,
    handler: async (params, { runtime }) =>
      runtime.createGitLabRepoIssue(gitLabRepoSelector(params), params.title, params.body)
  }),
  defineMethod({
    name: 'gitlab.updateIssue',
    permission: 'workspace',
    params: UpdateIssue,
    handler: async (params, { runtime }) =>
      runtime.updateGitLabRepoIssue(
        gitLabRepoSelector(params),
        params.number,
        params.updates,
        params.projectRef
      )
  }),
  defineMethod({
    name: 'gitlab.addIssueComment',
    permission: 'workspace',
    params: AddIssueComment,
    handler: async (params, { runtime }) =>
      runtime.addGitLabRepoIssueComment(
        gitLabRepoSelector(params),
        params.number,
        params.body,
        params.projectRef
      )
  }),
  defineMethod({
    name: 'gitlab.addMRComment',
    permission: 'workspace',
    params: AddMRComment,
    handler: async (params, { runtime }) =>
      runtime.addGitLabRepoMRComment(
        gitLabRepoSelector(params),
        params.iid,
        params.body,
        params.projectRef
      )
  }),
  defineMethod({
    name: 'gitlab.addMRInlineComment',
    permission: 'workspace',
    params: AddMRInlineComment,
    handler: async (params, { runtime }) =>
      runtime.addGitLabRepoMRInlineComment(
        gitLabRepoSelector(params),
        params.iid,
        params.input,
        params.projectRef
      )
  }),
  defineMethod({
    name: 'gitlab.resolveMRDiscussion',
    permission: 'workspace',
    params: ResolveMRDiscussion,
    handler: async (params, { runtime }) =>
      runtime.resolveGitLabRepoMRDiscussion(
        gitLabRepoSelector(params),
        params.iid,
        params.discussionId,
        params.resolved,
        params.projectRef
      )
  }),
  defineMethod({
    name: 'gitlab.jobTrace',
    permission: 'workspace',
    params: JobTrace,
    handler: async (params, { runtime }) => {
      const result = await runtime.getGitLabRepoJobTrace(
        gitLabRepoSelector(params),
        params.jobId,
        params.projectRef
      )
      return params.logExcerpt ? toGitLabJobLogExcerptResult(result) : result
    }
  }),
  defineMethod({
    name: 'gitlab.retryJob',
    permission: 'workspace',
    params: RetryJob,
    handler: async (params, { runtime }) =>
      runtime.retryGitLabRepoJob(gitLabRepoSelector(params), params.jobId, params.projectRef)
  }),
  defineMethod({
    name: 'gitlab.mergeMR',
    permission: 'workspace',
    params: MergeMr,
    handler: async (params, { runtime }) =>
      runtime.mergeGitLabRepoMR(
        gitLabRepoSelector(params),
        params.iid,
        params.method,
        params.projectRef,
        params.expectedHeadSha
      )
  }),
  defineMethod({
    name: 'gitlab.updateMRState',
    permission: 'workspace',
    params: UpdateMrState,
    handler: async (params, { runtime }) =>
      runtime.updateGitLabRepoMRState(
        gitLabRepoSelector(params),
        params.iid,
        params.state,
        params.projectRef
      )
  }),
  defineMethod({
    name: 'gitlab.updateMR',
    permission: 'workspace',
    params: UpdateMr,
    handler: async (params, { runtime }) =>
      runtime.updateGitLabRepoMR(
        gitLabRepoSelector(params),
        params.iid,
        params.updates,
        params.projectRef
      )
  }),
  defineMethod({
    name: 'gitlab.updateMRReviewers',
    permission: 'workspace',
    params: UpdateMrReviewers,
    handler: async (params, { runtime }) =>
      runtime.updateGitLabRepoMRReviewers(
        gitLabRepoSelector(params),
        params.iid,
        params.reviewerIds,
        params.projectRef
      )
  }),
  defineMethod({
    name: 'gitlab.workItemDetails',
    permission: 'workspace',
    params: WorkItemDetails,
    handler: async (params, { runtime }) =>
      runtime.getGitLabRepoWorkItemDetails(
        gitLabRepoSelector(params),
        params.iid,
        params.type,
        params.projectRef,
        params.includeReviewDetails
      )
  }),
  defineMethod({
    name: 'gitlab.workItemByPath',
    permission: 'workspace',
    params: WorkItemByPath,
    handler: async (params, { runtime }) =>
      runtime.getGitLabRepoWorkItemByPath(
        gitLabRepoSelector(params),
        { host: params.host, path: params.path },
        params.iid,
        params.type
      )
  })
]
