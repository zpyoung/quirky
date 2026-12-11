import { z } from 'zod'
import { isSameBotReviewIdentity, type BotReviewIdentity } from '../../../../shared/bots/bot-review'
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
const identityData = z.object({ viewer, repository })
const noErrors = z.array(z.unknown()).max(0).optional()
const identityResponse = z.object({ errors: noErrors, data: identityData })
const response = z.object({
  errors: noErrors,
  data: identityData.extend({
    search: z.object({
      nodes: z.array(z.unknown()).max(AUTHORED_REVIEW_PAGE_SIZE),
      pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() })
    })
  })
})
const identityFields = `
  viewer { id login }
  repository(owner: $owner, name: $name) { id nameWithOwner }`
const identityQuery = `query($owner: String!, $name: String!) { ${identityFields} }`
const query = `query($owner: String!, $name: String!, $search: String!, $after: String) {
  ${identityFields}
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
async function withGitHubReviewIdentity<T>(
  remote: GitHubRemoteIdentity,
  options: GhExecOptions,
  signal: AbortSignal,
  read: (
    identity: BotReviewIdentity,
    project: string,
    login: string,
    graphql: (query: string, fields?: string[]) => Promise<unknown>
  ) => T | Promise<T>
): Promise<T> {
  const { host, owner, repo } = remote
  const project = `${owner}/${repo}`
  if (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(project)) {
    throw new Error('Unsupported GitHub repository identity')
  }
  const exec = { ...options, host, idempotent: false, signal, timeout: 10_000 }
  const graphql = async (operation: string, fields: string[] = []): Promise<unknown> =>
    JSON.parse(
      (
        await ghExecFileAsync(
          [
            'api',
            'graphql',
            '-f',
            `query=${operation}`,
            '-f',
            `owner=${owner}`,
            '-f',
            `name=${repo}`,
            ...fields
          ],
          exec
        )
      ).stdout
    )
  if (options.ghAccount && options.ghAccount.host.toLowerCase() !== host) {
    throw new Error('GitHub account is configured for a different host')
  }
  await acquire(signal)
  try {
    const { data } = identityResponse.parse(await graphql(identityQuery))
    const { viewer: account, repository: result } = data
    if (
      result.nameWithOwner.toLowerCase() !== project.toLowerCase() ||
      (options.ghAccount && account.login.toLowerCase() !== options.ghAccount.user.toLowerCase())
    ) {
      throw new Error('GitHub returned a different repository or account')
    }
    signal.throwIfAborted()
    return await read(
      { provider: 'github', host, projectId: result.id, accountId: account.id },
      project,
      account.login,
      graphql
    )
  } finally {
    release()
  }
}

export function identifyGitHubReviewSource(
  remote: GitHubRemoteIdentity,
  options: GhExecOptions,
  signal: AbortSignal
): Promise<BotReviewIdentity> {
  return withGitHubReviewIdentity(remote, options, signal, (identity) => identity)
}

export function readGitHubAuthoredReviewPage(
  remote: GitHubRemoteIdentity,
  options: GhExecOptions,
  expected: BotReviewIdentity,
  cursor: string | null,
  signal: AbortSignal
): Promise<AuthoredReviewPage | null> {
  return withGitHubReviewIdentity(
    remote,
    options,
    signal,
    async (identity, project, login, graphql) => {
      if (!isSameBotReviewIdentity(identity, expected)) {
        return null
      }
      const fields = ['-f', `search=repo:${project} is:pr author:${login} sort:updated-desc`]
      if (cursor !== null) {
        fields.push('-f', `after=${cursor}`)
      }
      const { data } = response.parse(await graphql(query, fields))
      if (
        data.viewer.id !== identity.accountId ||
        data.viewer.login.toLowerCase() !== login.toLowerCase() ||
        data.repository.id !== identity.projectId ||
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
        if (pr.author?.id !== identity.accountId || pr.baseRepository?.id !== identity.projectId) {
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
        ...identity,
        project,
        reviews,
        next: data.search.pageInfo.hasNextPage ? data.search.pageInfo.endCursor : null
      }
    }
  )
}
