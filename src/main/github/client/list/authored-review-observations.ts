import { z } from 'zod'
import type { GitHubRemoteIdentity } from '../../github-remote-identity-parsing'
import type { GhExecOptions } from '../../../git/command-runner/gh-exec-file'
import { acquire, ghExecFileAsync, release } from '../../gh-utils'
import {
  AUTHORED_REVIEW_PAGE_SIZE,
  isReviewHead,
  type AuthoredReview,
  type AuthoredReviewPage
} from '../../../source-control/authored-review-observation'

const viewer = z.object({ id: z.string().min(1), login: z.string().regex(/^[a-z0-9][a-z0-9-]*$/i) })
const repository = z.object({ id: z.string().min(1), nameWithOwner: z.string() })
const row = z.object({
  number: z.number().int().positive(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  isDraft: z.boolean(),
  headRefOid: z.string().nullish(),
  mergeable: z.enum(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']).nullish(),
  reviewDecision: z.enum(['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED']).nullish(),
  author: z.object({ id: z.string() }).nullable(),
  baseRepository: repository.nullable(),
  commits: z
    .object({
      nodes: z.array(
        z
          .object({
            commit: z.object({
              oid: z.string(),
              statusCheckRollup: z.object({ state: z.string() }).nullable()
            })
          })
          .nullable()
      )
    })
    .optional()
})
const response = z.object({
  errors: z.array(z.unknown()).max(0).optional(),
  data: z.object({
    viewer,
    repository,
    search: z.object({
      nodes: z.array(z.unknown()).max(AUTHORED_REVIEW_PAGE_SIZE),
      pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() })
    })
  })
})

const query = `query($owner: String!, $name: String!, $search: String!, $after: String) {
  viewer { id login }
  repository(owner: $owner, name: $name) { id nameWithOwner }
  search(type: ISSUE, query: $search, first: ${AUTHORED_REVIEW_PAGE_SIZE}, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest {
      number state isDraft headRefOid mergeable reviewDecision
      author { ... on User { id } }
      baseRepository { id nameWithOwner }
      commits(last: 1) { nodes { commit { oid statusCheckRollup { state } } } }
    } }
  }
}`
export async function readGitHubAuthoredReviewPage(
  identity: GitHubRemoteIdentity,
  options: GhExecOptions,
  cursor: string | null,
  signal: AbortSignal
): Promise<AuthoredReviewPage> {
  const { host, owner, repo } = identity
  const project = `${owner}/${repo}`
  if (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(project)) {
    throw new Error('Unsupported GitHub repository identity')
  }
  const exec = { ...options, host, idempotent: false, signal, timeout: 10_000 }
  await acquire(signal)
  try {
    const account = viewer.parse(
      JSON.parse(
        (await ghExecFileAsync(['api', 'user', '--jq', '{id: .node_id, login: .login}'], exec))
          .stdout
      )
    )
    if (options.ghAccount && account.login.toLowerCase() !== options.ghAccount.user.toLowerCase()) {
      throw new Error('GitHub account did not match the repository binding')
    }
    const args = [
      'api',
      'graphql',
      '-f',
      `query=${query}`,
      '-f',
      `owner=${owner}`,
      '-f',
      `name=${repo}`,
      '-f',
      `search=repo:${project} is:pr author:${account.login} sort:updated-desc`
    ]
    if (cursor !== null) {
      args.push('-f', `after=${cursor}`)
    }
    const { data } = response.parse(JSON.parse((await ghExecFileAsync(args, exec)).stdout))
    if (
      data.viewer.id !== account.id ||
      data.repository.nameWithOwner.toLowerCase() !== project.toLowerCase()
    ) {
      throw new Error('GitHub review repository or account changed during the read')
    }
    const reviews = data.search.nodes.flatMap((value): AuthoredReview[] => {
      const parsed = row.safeParse(value)
      if (!parsed.success) {
        return []
      }
      const pr = parsed.data
      if (pr.author?.id !== account.id || pr.baseRepository?.id !== data.repository.id) {
        return []
      }
      const head = isReviewHead(pr.headRefOid) ? pr.headRefOid : null
      const commit = pr.commits?.nodes[0]?.commit
      const status = commit?.oid === head ? commit?.statusCheckRollup?.state : undefined
      return [
        {
          number: pr.number,
          state:
            pr.state === 'OPEN'
              ? pr.isDraft
                ? 'draft'
                : 'open'
              : pr.state === 'MERGED'
                ? 'merged'
                : 'closed',
          head,
          checks:
            status === 'SUCCESS'
              ? 'green'
              : status === 'FAILURE' || status === 'ERROR'
                ? 'red'
                : null,
          conflict:
            pr.mergeable == null || pr.mergeable === 'UNKNOWN'
              ? null
              : pr.mergeable === 'CONFLICTING',
          changesRequested:
            pr.reviewDecision === undefined ? null : pr.reviewDecision === 'CHANGES_REQUESTED'
        }
      ]
    })
    return {
      provider: 'github',
      host,
      project,
      projectId: data.repository.id,
      accountId: account.id,
      reviews,
      next: data.search.pageInfo.hasNextPage ? data.search.pageInfo.endCursor : null
    }
  } finally {
    release()
  }
}
