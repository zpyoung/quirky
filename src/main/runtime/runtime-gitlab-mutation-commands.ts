import type {
  GitLabIssueUpdate,
  GitLabMRInlineCommentInput,
  GitLabMRUpdate,
  GitLabProjectRef
} from '../../shared/gitlab-types'
import type { Repo } from '../../shared/repo-types'
import {
  addIssueComment,
  addMRComment,
  addMRInlineComment,
  closeMR,
  createIssue,
  getJobTrace,
  mergeMR,
  reopenMR,
  resolveMRDiscussion,
  retryJob,
  updateIssue,
  updateMR,
  updateMRReviewers
} from '../gitlab/client'
import { getRepoRoutingConnectionId } from '../../shared/execution-host'
import type { RuntimeRepoSelector } from './runtime-repo-selector'

type LocalGitArgs = [] | [{ wslDistro?: string }]

export class RuntimeGitLabMutationCommands {
  constructor(
    private readonly deps: {
      resolveRepo: (selector: RuntimeRepoSelector) => Promise<Repo>
      getLocalGitArgs: (repo: Repo) => LocalGitArgs
    }
  ) {}

  async createGitLabRepoIssue(repoSelector: RuntimeRepoSelector, title: string, body: string) {
    const repo = await this.deps.resolveRepo(repoSelector)
    return createIssue(
      repo.path,
      title,
      body,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      ...this.deps.getLocalGitArgs(repo)
    )
  }

  async updateGitLabRepoIssue(
    repoSelector: RuntimeRepoSelector,
    number: number,
    updates: GitLabIssueUpdate,
    projectRef?: GitLabProjectRef | null
  ) {
    const repo = await this.deps.resolveRepo(repoSelector)
    return updateIssue(
      repo.path,
      number,
      updates,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      projectRef,
      ...this.deps.getLocalGitArgs(repo)
    )
  }

  async addGitLabRepoIssueComment(
    repoSelector: RuntimeRepoSelector,
    number: number,
    body: string,
    projectRef?: GitLabProjectRef | null
  ) {
    const repo = await this.deps.resolveRepo(repoSelector)
    return addIssueComment(
      repo.path,
      number,
      body,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      projectRef,
      ...this.deps.getLocalGitArgs(repo)
    )
  }

  async addGitLabRepoMRComment(
    repoSelector: RuntimeRepoSelector,
    iid: number,
    body: string,
    projectRef?: GitLabProjectRef | null
  ) {
    const repo = await this.deps.resolveRepo(repoSelector)
    return addMRComment(
      repo.path,
      iid,
      body,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      projectRef,
      ...this.deps.getLocalGitArgs(repo)
    )
  }

  async addGitLabRepoMRInlineComment(
    repoSelector: RuntimeRepoSelector,
    iid: number,
    input: GitLabMRInlineCommentInput,
    projectRef?: GitLabProjectRef | null
  ) {
    const repo = await this.deps.resolveRepo(repoSelector)
    return addMRInlineComment(
      repo.path,
      iid,
      input,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      projectRef,
      ...this.deps.getLocalGitArgs(repo)
    )
  }

  async resolveGitLabRepoMRDiscussion(
    repoSelector: RuntimeRepoSelector,
    iid: number,
    discussionId: string,
    resolved: boolean,
    projectRef?: GitLabProjectRef | null
  ) {
    const repo = await this.deps.resolveRepo(repoSelector)
    return resolveMRDiscussion(
      repo.path,
      iid,
      discussionId,
      resolved,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      projectRef,
      ...this.deps.getLocalGitArgs(repo)
    )
  }

  async getGitLabRepoJobTrace(
    repoSelector: RuntimeRepoSelector,
    jobId: number,
    projectRef?: GitLabProjectRef | null
  ) {
    const repo = await this.deps.resolveRepo(repoSelector)
    return getJobTrace(
      repo.path,
      jobId,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      projectRef,
      ...this.deps.getLocalGitArgs(repo)
    )
  }

  async retryGitLabRepoJob(
    repoSelector: RuntimeRepoSelector,
    jobId: number,
    projectRef?: GitLabProjectRef | null
  ) {
    const repo = await this.deps.resolveRepo(repoSelector)
    return retryJob(
      repo.path,
      jobId,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      projectRef,
      ...this.deps.getLocalGitArgs(repo)
    )
  }

  async mergeGitLabRepoMR(
    repoSelector: RuntimeRepoSelector,
    iid: number,
    method?: 'merge' | 'squash' | 'rebase',
    projectRef?: GitLabProjectRef | null,
    expectedHeadSha?: string | null
  ) {
    const repo = await this.deps.resolveRepo(repoSelector)
    return mergeMR(
      repo.path,
      iid,
      method ?? 'merge',
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      projectRef,
      expectedHeadSha ?? null,
      ...this.deps.getLocalGitArgs(repo)
    )
  }

  async updateGitLabRepoMRState(
    repoSelector: RuntimeRepoSelector,
    iid: number,
    state: 'opened' | 'closed',
    projectRef?: GitLabProjectRef | null
  ) {
    const repo = await this.deps.resolveRepo(repoSelector)
    const updateState = state === 'closed' ? closeMR : reopenMR
    return updateState(
      repo.path,
      iid,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      projectRef,
      ...this.deps.getLocalGitArgs(repo)
    )
  }

  async updateGitLabRepoMR(
    repoSelector: RuntimeRepoSelector,
    iid: number,
    updates: GitLabMRUpdate,
    projectRef?: GitLabProjectRef | null
  ) {
    const repo = await this.deps.resolveRepo(repoSelector)
    return updateMR(
      repo.path,
      iid,
      updates,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      projectRef,
      ...this.deps.getLocalGitArgs(repo)
    )
  }

  async updateGitLabRepoMRReviewers(
    repoSelector: RuntimeRepoSelector,
    iid: number,
    reviewerIds: number[],
    projectRef?: GitLabProjectRef | null
  ) {
    const repo = await this.deps.resolveRepo(repoSelector)
    return updateMRReviewers(
      repo.path,
      iid,
      reviewerIds,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      projectRef,
      ...this.deps.getLocalGitArgs(repo)
    )
  }
}
