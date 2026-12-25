import {
  addIssueCommentBySlug,
  clearProjectItemFieldValue,
  deleteIssueCommentBySlug,
  getProjectViewTable,
  getWorkItemDetailsBySlug,
  listAccessibleProjects,
  listAssignableUsersBySlug,
  listIssueTypesBySlug,
  listLabelsBySlug,
  listProjectViews,
  resolveProjectRef,
  updateIssueBySlug,
  updateIssueCommentBySlug,
  updateIssueTypeBySlug,
  updateProjectItemFieldValue,
  updatePullRequestBySlug
} from '../github/project-view'
import type {
  AddIssueCommentBySlugArgs,
  ClearProjectItemFieldArgs,
  DeleteIssueCommentBySlugArgs,
  GetProjectViewTableArgs,
  ListAccessibleProjectsArgs,
  ListAssignableUsersBySlugArgs,
  ListIssueTypesBySlugArgs,
  ListLabelsBySlugArgs,
  ListProjectViewsArgs,
  ProjectWorkItemDetailsBySlugArgs,
  ResolveProjectRefArgs,
  UpdateIssueBySlugArgs,
  UpdateIssueCommentBySlugArgs,
  UpdateIssueTypeBySlugArgs,
  UpdateProjectItemFieldArgs,
  UpdatePullRequestBySlugArgs
} from '../../shared/github/project-request-types'
import type { Repo } from '../../shared/repo-types'
import type { LocalProjectGhExecOptions } from '../project-runtime-git-options'
import { withGhProjectAccount } from '../git/command-runner/gh-project-account-scope'
import type { RuntimeRepoSelector } from './runtime-repo-selector'

type RuntimeGitHubProjectCommandsDeps = {
  resolveRepo: (selector: RuntimeRepoSelector) => Promise<Repo>
  getLocalGitArgs: (repo: Repo) => [] | [LocalProjectGhExecOptions]
}

export class RuntimeGitHubProjectCommands {
  constructor(private readonly deps: RuntimeGitHubProjectCommandsDeps) {}

  listGitHubProjects(args?: ListAccessibleProjectsArgs) {
    return listAccessibleProjects(args)
  }
  listGitHubLabelsBySlug(args: ListLabelsBySlugArgs) {
    return listLabelsBySlug(args)
  }
  listGitHubAssignableUsersBySlug(args: ListAssignableUsersBySlugArgs) {
    return listAssignableUsersBySlug(args)
  }
  listGitHubIssueTypesBySlug(args: ListIssueTypesBySlugArgs) {
    return listIssueTypesBySlug(args)
  }
  resolveGitHubProjectRef(args: ResolveProjectRefArgs) {
    return resolveProjectRef(args)
  }
  listGitHubProjectViews(args: ListProjectViewsArgs) {
    return listProjectViews(args)
  }
  getGitHubProjectViewTable(args: GetProjectViewTableArgs) {
    return getProjectViewTable(args)
  }
  getGitHubProjectWorkItemDetailsBySlug(args: ProjectWorkItemDetailsBySlugArgs) {
    return getWorkItemDetailsBySlug(args)
  }
  updateGitHubProjectItemField(args: UpdateProjectItemFieldArgs) {
    return updateProjectItemFieldValue(args)
  }
  clearGitHubProjectItemField(args: ClearProjectItemFieldArgs) {
    return clearProjectItemFieldValue(args)
  }
  updateGitHubIssueBySlug(args: UpdateIssueBySlugArgs) {
    return updateIssueBySlug(args)
  }
  updateGitHubPullRequestBySlug(args: UpdatePullRequestBySlugArgs) {
    return updatePullRequestBySlug(args)
  }
  updateGitHubIssueTypeBySlug(args: UpdateIssueTypeBySlugArgs) {
    return updateIssueTypeBySlug(args)
  }
  addGitHubIssueCommentBySlug(args: AddIssueCommentBySlugArgs) {
    return addIssueCommentBySlug(args)
  }
  updateGitHubIssueCommentBySlug(
    args: UpdateIssueCommentBySlugArgs,
    accountRepo?: RuntimeRepoSelector
  ) {
    return this.withRepoAccount(accountRepo, () => updateIssueCommentBySlug(args))
  }
  deleteGitHubIssueCommentBySlug(
    args: DeleteIssueCommentBySlugArgs,
    accountRepo?: RuntimeRepoSelector
  ) {
    return this.withRepoAccount(accountRepo, () => deleteIssueCommentBySlug(args))
  }

  private async withRepoAccount<T>(
    accountRepo: RuntimeRepoSelector | undefined,
    request: () => Promise<T>
  ): Promise<T> {
    if (!accountRepo) {
      return request()
    }
    const repo = await this.deps.resolveRepo(accountRepo)
    const [ghOptions] = this.deps.getLocalGitArgs(repo)
    return withGhProjectAccount(repo.path, ghOptions?.ghAccount, request)
  }
}
