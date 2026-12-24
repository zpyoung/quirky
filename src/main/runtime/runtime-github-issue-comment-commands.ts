import type { GitHubCreateIssueFields, GitHubIssueUpdate } from '../../shared/issue-mutation-types'
import type { GitHubOwnerRepo } from '../../shared/github/pull-request-types'
import type { GitHubPRReviewCommentInput } from '../../shared/github/comment-types'
import type { Repo } from '../../shared/repo-types'
import type { LocalProjectGhExecOptions } from '../project-runtime-git-options'
import {
  addIssueComment,
  addPRReviewComment,
  addPRReviewCommentReply,
  createIssue,
  updateIssue
} from '../github/client'
import { getRepoRoutingConnectionId } from '../../shared/execution-host'
import type { RuntimeRepoSelector } from './runtime-repo-selector'

type LocalGitArgs = [] | [LocalProjectGhExecOptions]

type RuntimeGitHubIssueCommentCommandsDeps = {
  resolveRepo: (selector: RuntimeRepoSelector) => Promise<Repo>
  getLocalGitArgs: (repo: Repo) => LocalGitArgs
}

export class RuntimeGitHubIssueCommentCommands {
  constructor(private readonly deps: RuntimeGitHubIssueCommentCommandsDeps) {}

  async createRepoIssue(
    repoSelector: RuntimeRepoSelector,
    title: string,
    body: string,
    fields?: GitHubCreateIssueFields
  ): Promise<Awaited<ReturnType<typeof createIssue>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    return createIssue(
      repo.path,
      title,
      body,
      repo.issueSourcePreference,
      getRepoRoutingConnectionId(repo),
      fields,
      ...this.deps.getLocalGitArgs(repo)
    )
  }

  async updateRepoIssue(
    repoSelector: RuntimeRepoSelector,
    number: number,
    updates: GitHubIssueUpdate,
    ownerRepo?: GitHubOwnerRepo
  ): Promise<Awaited<ReturnType<typeof updateIssue>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    return updateIssue(
      repo.path,
      number,
      updates,
      getRepoRoutingConnectionId(repo),
      this.deps.getLocalGitArgs(repo)[0],
      repo.issueSourcePreference,
      ...(ownerRepo ? [ownerRepo] : [])
    )
  }

  async addRepoIssueComment(
    repoSelector: RuntimeRepoSelector,
    number: number,
    body: string,
    prRepo?: GitHubOwnerRepo | null,
    type?: 'issue' | 'pr'
  ): Promise<Awaited<ReturnType<typeof addIssueComment>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const text = body.trim()
    if (!text) {
      return { ok: false, error: 'Comment body required' }
    }
    return addIssueComment(
      repo.path,
      number,
      text,
      getRepoRoutingConnectionId(repo),
      prRepo ?? null,
      this.deps.getLocalGitArgs(repo)[0],
      // Why: the issue source selector only scopes issues; PR comments keep their resolution.
      type === 'pr' ? undefined : repo.issueSourcePreference
    )
  }

  async addRepoPRReviewComment(
    repoSelector: RuntimeRepoSelector,
    args: Omit<GitHubPRReviewCommentInput, 'repoPath'>
  ): Promise<Awaited<ReturnType<typeof addPRReviewComment>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    if (args.startLine !== undefined && args.startLine > args.line) {
      return { ok: false, error: 'Invalid start line' }
    }
    const body = args.body.trim()
    if (!body) {
      return { ok: false, error: 'Comment body required' }
    }
    return addPRReviewComment({
      repoPath: repo.path,
      connectionId: getRepoRoutingConnectionId(repo),
      localGitOptions: this.deps.getLocalGitArgs(repo)[0],
      ...args,
      commitId: args.commitId.trim(),
      body
    })
  }

  async addRepoPRReviewCommentReply(
    repoSelector: RuntimeRepoSelector,
    args: {
      prNumber: number
      commentId: number
      body: string
      threadId?: string
      path?: string
      line?: number
      prRepo?: GitHubOwnerRepo | null
    }
  ): Promise<Awaited<ReturnType<typeof addPRReviewCommentReply>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const body = args.body.trim()
    if (!body) {
      return { ok: false, error: 'Comment body required' }
    }
    return addPRReviewCommentReply(
      repo.path,
      args.prNumber,
      args.commentId,
      body,
      args.threadId,
      args.path,
      args.line,
      getRepoRoutingConnectionId(repo),
      args.prRepo ?? null,
      ...this.deps.getLocalGitArgs(repo)
    )
  }
}
