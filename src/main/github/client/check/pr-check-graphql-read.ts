import { ghExecFileAsync } from '../../gh-utils'
import { extractExecError } from '../../../git/exec-error'
import { githubRepositoryWebHost, type GitHubApiRepository } from '../../github-api-repository'
import { githubReadExecutionScope } from '../../github-read-execution-scope'
import { noteRepositoryRateLimitSpend } from '../../rate-limit'
import type { GhExecOptions } from '../github-exec-scope'
import {
  prChecksRollupQuery,
  type GraphQLCheckSuite,
  type GraphQLPageInfo,
  type GraphQLPRChecksCommit,
  type GraphQLPRChecksResponse,
  type GraphQLStatusCheckContext,
  type PRChecksConnectionKind
} from './pr-checks-graphql-query'

type GraphQLRead = { payload: unknown; failure?: { error: unknown } }

// Why: a page of contexts or suites is 100 rows, so this bounds a runaway read at 2,000 of each.
const MAX_PAGES_PER_CONNECTION = 20

// Why: old GHES schemas lack WorkflowRun.event or Workflow.databaseId, and some tokens are denied
// workflowRun. Those credentials (by host) read checks without it, so superseded runs stay.
const credentialsWithoutWorkflowRunByHost = new Map<string, Set<string>>()
export function _resetWorkflowRunFallbackForTests(): void {
  credentialsWithoutWorkflowRunByHost.clear()
}

const credentialByOptions = new WeakMap<GhExecOptions, string>()

function credentialScope(options: GhExecOptions): string {
  let scope = credentialByOptions.get(options)
  if (scope === undefined) {
    const { signal: _signal, ...executionOptions } = options
    scope = githubReadExecutionScope(executionOptions)
    credentialByOptions.set(options, scope)
  }
  return scope
}

const MISSING_WORKFLOW_RUN_FIELD =
  /Field '(?:workflowRun|event|workflow|databaseId)' doesn't exist on type '(?:CheckSuite|WorkflowRun|Workflow)'/

function parseGraphQLErrors(
  payload: unknown
): { type?: unknown; message?: unknown; path?: unknown }[] {
  const errors =
    typeof payload === 'object' && payload !== null
      ? Object.getOwnPropertyDescriptor(payload, 'errors')?.value
      : undefined
  return Array.isArray(errors) ? errors : []
}

function workflowRunUnavailable({ payload, failure }: GraphQLRead): boolean {
  // gh exits nonzero whenever the response carries GraphQL errors.
  if (!failure) {
    return false
  }
  const errors = parseGraphQLErrors(payload)
  return (
    errors.length > 0 &&
    errors.every(
      ({ type, message, path }) =>
        (type === 'FORBIDDEN' && Array.isArray(path) && path.includes('workflowRun')) ||
        MISSING_WORKFLOW_RUN_FIELD.test(typeof message === 'string' ? message : '')
    )
  )
}

async function readGraphQL(
  ownerRepo: GitHubApiRepository,
  prNumber: number,
  ghOptions: GhExecOptions,
  kind: PRChecksConnectionKind | undefined,
  cursor: string | undefined,
  withWorkflowRun: boolean
): Promise<GraphQLRead> {
  const args = [
    'api',
    'graphql',
    '-f',
    `owner=${ownerRepo.owner}`,
    '-f',
    `repo=${ownerRepo.repo}`,
    '-F',
    `pr=${prNumber}`,
    ...(cursor ? ['-f', `${kind === 'suites' ? 'suitesCursor' : 'checksCursor'}=${cursor}`] : []),
    '-f',
    `query=${prChecksRollupQuery(kind, withWorkflowRun)}`
  ]
  noteRepositoryRateLimitSpend(ownerRepo, 'graphql', 1, ghOptions)
  let stdout: string
  let failure: { error: unknown } | undefined
  try {
    stdout = (await ghExecFileAsync(args, ghOptions)).stdout
  } catch (error) {
    failure = { error }
    stdout = extractExecError(error).stdout
  }
  try {
    return { payload: JSON.parse(stdout), failure }
  } catch {
    return { payload: undefined, failure }
  }
}

/** Reads with `checkSuite.workflowRun` details selected, retrying once without them when the host
 *  schema or credential rejects them; later reads with that host and credential skip them. */
async function readWithWorkflowRunFallback(
  ownerRepo: GitHubApiRepository,
  prNumber: number,
  ghOptions: GhExecOptions,
  kind: PRChecksConnectionKind | undefined,
  cursor: string | undefined
): Promise<GraphQLRead> {
  const host = githubRepositoryWebHost(ownerRepo).toLowerCase()
  const read = (withWorkflowRun: boolean): Promise<GraphQLRead> =>
    readGraphQL(ownerRepo, prNumber, ghOptions, kind, cursor, withWorkflowRun)
  if (credentialsWithoutWorkflowRunByHost.get(host)?.has(credentialScope(ghOptions))) {
    return read(false)
  }
  const response = await read(true)
  if (!workflowRunUnavailable(response)) {
    return response
  }
  const denied = credentialsWithoutWorkflowRunByHost.get(host) ?? new Set<string>()
  denied.add(credentialScope(ghOptions))
  credentialsWithoutWorkflowRunByHost.set(host, denied)
  return read(false)
}

function firstCommit(response: GraphQLPRChecksResponse): GraphQLPRChecksCommit | null | undefined {
  return response.data?.repository?.pullRequest?.commits?.nodes?.[0]?.commit
}

async function readPage(
  ownerRepo: GitHubApiRepository,
  prNumber: number,
  ghOptions: GhExecOptions,
  kind: PRChecksConnectionKind | undefined,
  cursor: string | undefined
): Promise<GraphQLPRChecksResponse> {
  const { payload, failure } = await readWithWorkflowRunFallback(
    ownerRepo,
    prNumber,
    ghOptions,
    kind,
    cursor
  )
  if (failure) {
    throw failure.error
  }
  if (!payload || typeof payload !== 'object') {
    throw new Error('Unreadable PR checks response')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every field of the response type is optional, so any object satisfies it
  return payload as GraphQLPRChecksResponse
}

class PRHeadMovedError extends Error {}

function headOf(response: GraphQLPRChecksResponse): string | null | undefined {
  return response.data?.repository?.pullRequest?.headRefOid
}

async function readAllPagesOnce(
  ownerRepo: GitHubApiRepository,
  prNumber: number,
  ghOptions: GhExecOptions
): Promise<GraphQLPRChecksResponse> {
  const response = await readPage(ownerRepo, prNumber, ghOptions, undefined, undefined)
  const commit = firstCommit(response)
  if (!commit) {
    return response
  }
  const head = headOf(response)
  const contexts: GraphQLStatusCheckContext[] = [
    ...(commit.statusCheckRollup?.contexts?.nodes ?? [])
  ]
  const suites: GraphQLCheckSuite[] = [...(commit.checkSuites?.nodes ?? [])]

  const continuePages = async <T>(
    kind: PRChecksConnectionKind,
    first: GraphQLPageInfo | null | undefined,
    into: T[],
    nodesOf: (
      page: GraphQLPRChecksCommit
    ) => { nodes?: T[] | null; pageInfo?: GraphQLPageInfo | null } | null | undefined
  ): Promise<void> => {
    let info = first
    for (
      let page = 1;
      info?.hasNextPage && info.endCursor && page < MAX_PAGES_PER_CONNECTION;
      page++
    ) {
      const nextResponse = await readPage(ownerRepo, prNumber, ghOptions, kind, info.endCursor)
      const nextHead = headOf(nextResponse)
      if (head && nextHead && head !== nextHead) {
        throw new PRHeadMovedError()
      }
      const next = firstCommit(nextResponse)
      const connection = next ? nodesOf(next) : null
      into.push(...(connection?.nodes ?? []))
      info = connection?.pageInfo
    }
  }
  await continuePages(
    'contexts',
    commit.statusCheckRollup?.contexts?.pageInfo,
    contexts,
    (page) => page.statusCheckRollup?.contexts
  )
  await continuePages('suites', commit.checkSuites?.pageInfo, suites, (page) => page.checkSuites)

  return {
    data: {
      repository: {
        pullRequest: {
          ...response.data?.repository?.pullRequest,
          commits: {
            nodes: [
              {
                commit: {
                  statusCheckRollup: { contexts: { nodes: contexts } },
                  checkSuites: { nodes: suites }
                }
              }
            ]
          }
        }
      }
    }
  }
}

// Why: a poll that lands right after another costs up to 41 GraphQL calls; a few seconds of reuse
// absorbs back-to-back polls without hiding a check that just finished.
const CHECKS_READ_CACHE_TTL_MS = 5_000
const CHECKS_READ_CACHE_MAX = 64
const recentChecksReads = new Map<string, { at: number; response: GraphQLPRChecksResponse }>()

export function _resetChecksReadCacheForTests(): void {
  recentChecksReads.clear()
}

/**
 * Reads every page of the PR head's check contexts and check suites and returns them as one
 * response that belongs to a single head commit. A push between pages restarts the read once;
 * a second move throws so the caller falls back. With a known `headSha`, a read is reused for a
 * few seconds; without one the read is never cached because the key could not pin the head.
 */
export async function readGraphQLPRChecks(
  ownerRepo: GitHubApiRepository,
  prNumber: number,
  ghOptions: GhExecOptions,
  options: { headSha?: string; noCache?: boolean } = {}
): Promise<GraphQLPRChecksResponse> {
  const cacheKey =
    options.headSha && !options.noCache
      ? JSON.stringify([
          githubRepositoryWebHost(ownerRepo),
          ownerRepo.owner,
          ownerRepo.repo,
          prNumber,
          options.headSha,
          credentialScope(ghOptions)
        ])
      : null
  if (cacheKey) {
    const hit = recentChecksReads.get(cacheKey)
    if (hit && Date.now() - hit.at < CHECKS_READ_CACHE_TTL_MS) {
      return hit.response
    }
  }
  let response: GraphQLPRChecksResponse
  try {
    response = await readAllPagesOnce(ownerRepo, prNumber, ghOptions)
  } catch (error) {
    if (!(error instanceof PRHeadMovedError)) {
      throw error
    }
    try {
      response = await readAllPagesOnce(ownerRepo, prNumber, ghOptions)
    } catch (retryError) {
      throw retryError instanceof PRHeadMovedError
        ? new Error('PR head moved while reading checks')
        : retryError
    }
  }
  if (cacheKey && headOf(response) === options.headSha) {
    if (recentChecksReads.size >= CHECKS_READ_CACHE_MAX) {
      recentChecksReads.clear()
    }
    recentChecksReads.set(cacheKey, { at: Date.now(), response })
  }
  return response
}
