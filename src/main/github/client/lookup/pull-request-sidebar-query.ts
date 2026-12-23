import { z } from 'zod'
import { ghExecFileAsync } from '../../gh-utils'
import { extractExecError } from '../../../git/exec-error'
import { githubHostExecOptions, type GitHubApiRepository } from '../../github-api-repository'
import { noteRepositoryRateLimitSpend } from '../../rate-limit'
import type { GhExecOptions } from '../github-exec-scope'
import type { PullRequestLookupData } from './pull-request-lookup-data'

const CHECKS_FIELDS = `commits(last: 1) {
  nodes {
    commit {
      oid
      statusCheckRollup {
        contexts(first: 100, after: $checksCursor) {
          nodes {
            __typename
            ... on CheckRun {
              status conclusion
              checkSuite { app { slug } }
              annotations(first: 10) { nodes { annotationLevel message } }
            }
            ... on StatusContext { state }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
  }
}`

const SIDEBAR_FIELDS = `{
      number title state url updatedAt isDraft mergeable reviewDecision mergeStateStatus
      autoMergeRequest { enabledAt }
      baseRefName headRefName baseRefOid headRefOid
      headRepositoryOwner { login }
      headRepository { name }
      author { login }
      ${CHECKS_FIELDS}
      stack { number size baseRefName }
      stackEntry { position }
}`

const SIDEBAR_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $checksCursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) ${SIDEBAR_FIELDS}
  }
}`

const CHECKS_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $checksCursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) { number ${CHECKS_FIELDS} }
  }
}`

const commitsSchema = z.object({
  nodes: z
    .array(
      z.object({
        commit: z.object({
          oid: z.string(),
          statusCheckRollup: z
            .object({
              contexts: z.object({
                nodes: z.array(z.record(z.string(), z.unknown()).nullable()),
                pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() })
              })
            })
            .nullable()
        })
      })
    )
    .max(1)
})
const errorsSchema = z
  .array(
    z.object({
      type: z.string().optional(),
      path: z.array(z.union([z.string(), z.number()])).optional()
    })
  )
  .optional()

const pullRequestSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  url: z.string(),
  updatedAt: z.string(),
  isDraft: z.boolean(),
  mergeable: z.enum(['UNKNOWN', 'MERGEABLE', 'CONFLICTING']),
  reviewDecision: z.enum(['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED']).nullable(),
  mergeStateStatus: z.string().nullable(),
  autoMergeRequest: z.object({ enabledAt: z.string() }).nullable(),
  baseRefName: z.string(),
  headRefName: z.string(),
  baseRefOid: z.string().nullable(),
  headRefOid: z.string().nullable(),
  headRepositoryOwner: z.object({ login: z.string() }).nullable(),
  headRepository: z.object({ name: z.string() }).nullable(),
  author: z.object({ login: z.string() }).nullable().optional(),
  commits: commitsSchema,
  stack: z.unknown().optional(),
  stackEntry: z.unknown().optional()
})
const stackSchema = z.object({
  number: z.number().int().positive(),
  size: z.number().int().positive(),
  baseRefName: z.string().trim().min(1)
})
const stackEntrySchema = z.object({ position: z.number().int().positive() })
const envelopeSchema = z.object({
  data: z.object({ repository: z.object({ pullRequest: pullRequestSchema }) }),
  errors: errorsSchema
})
const missingEnvelopeSchema = z.object({
  data: z.object({ repository: z.object({ pullRequest: z.null() }) }),
  errors: errorsSchema
})
const checksEnvelopeSchema = z.object({
  data: z.object({
    repository: z.object({
      pullRequest: z.object({ number: z.number(), commits: commitsSchema })
    })
  }),
  errors: errorsSchema
})

const batchEnvelopeSchema = z.object({
  data: z.object({ repository: z.record(z.string(), z.unknown()) }),
  errors: errorsSchema
})

export type PullRequestSidebarResponse = { payload: unknown; failure?: { error: unknown } }

async function readQuery(
  repository: GitHubApiRepository,
  options: GhExecOptions,
  query: string,
  numberArgs: string[]
): Promise<PullRequestSidebarResponse> {
  noteRepositoryRateLimitSpend(repository, 'graphql', 1)
  const args = [
    'api',
    'graphql',
    '-f',
    `query=${query}`,
    '-f',
    `owner=${repository.owner}`,
    '-f',
    `repo=${repository.repo}`,
    ...numberArgs
  ]
  let stdout: string
  let failure: { error: unknown } | undefined
  try {
    stdout = (await ghExecFileAsync(args, { ...options, ...githubHostExecOptions(repository) }))
      .stdout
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

export async function readPullRequestSidebarFirstPages(
  repository: GitHubApiRepository,
  numbers: readonly number[],
  options: GhExecOptions
): Promise<(PullRequestSidebarResponse | undefined)[]> {
  const aliases = numbers.map((_, index) => `pr${index}`)
  const variables = numbers.map((_, index) => `$number${index}: Int!`).join(', ')
  const selections = aliases.map(
    (alias, index) => `${alias}: pullRequest(number: $number${index}) ${SIDEBAR_FIELDS}`
  )
  const response = await readQuery(
    repository,
    options,
    `query($owner: String!, $repo: String!, ${variables}, $checksCursor: String) {
      repository(owner: $owner, name: $repo) { ${selections.join('\n')} }
    }`,
    numbers.flatMap((number, index) => ['-F', `number${index}=${number}`])
  )
  const parsed = batchEnvelopeSchema.safeParse(response.payload)
  const errors = parsed.success ? (parsed.data.errors ?? []) : []
  if (
    !parsed.success ||
    errors.some(
      ({ path }) =>
        path?.[0] !== 'repository' || typeof path[1] !== 'string' || !aliases.includes(path[1])
    )
  ) {
    if (response.failure) {
      throw response.failure.error
    }
    return []
  }
  return aliases.map((alias) => ({
    payload: {
      data: { repository: { pullRequest: parsed.data.data.repository[alias] } },
      errors: errors
        .filter(({ path }) => path?.[1] === alias)
        .map(({ type, path }) => ({
          type,
          path: ['repository', 'pullRequest', ...(path?.slice(2) ?? [])]
        }))
    }
  }))
}

export async function readPullRequestSidebarQuery(
  repository: GitHubApiRepository,
  number: number,
  options: GhExecOptions
): Promise<PullRequestLookupData | null | undefined> {
  if (repository.host?.toLowerCase() !== 'github.com') {
    return undefined
  }
  const response = await readQuery(repository, options, SIDEBAR_QUERY, ['-F', `number=${number}`])
  return parsePullRequestSidebarResponse(repository, number, options, response)
}

export async function readPullRequestCheckRollup(
  repository: GitHubApiRepository,
  number: number,
  head: string,
  options: GhExecOptions
): Promise<unknown[] | undefined> {
  const response = await readQuery(repository, options, CHECKS_QUERY, ['-F', `number=${number}`])
  if (response.failure) {
    throw response.failure.error
  }
  const parsed = checksEnvelopeSchema.safeParse(response.payload)
  const pr =
    parsed.success && !parsed.data.errors?.length ? parsed.data.data.repository.pullRequest : null
  const commit = pr?.commits.nodes[0]?.commit
  if (pr?.number !== number || !commit || commit.oid !== head) {
    return undefined
  }
  const read = await completeCheckRollup(repository, number, options, commit)
  return read?.complete ? read.rollup : undefined
}

async function completeCheckRollup(
  repository: GitHubApiRepository,
  number: number,
  options: GhExecOptions,
  commit: z.infer<typeof commitsSchema>['nodes'][number]['commit'] | undefined
): Promise<{ rollup: unknown[]; complete: boolean } | undefined> {
  let contexts = commit?.statusCheckRollup?.contexts
  const rollup: unknown[] = []
  let complete = commit !== undefined
  const cursors = new Set<string>()
  for (;;) {
    for (const node of contexts?.nodes ?? []) {
      if (node) {
        rollup.push(node)
      } else {
        complete = false
      }
    }
    if (!contexts?.pageInfo.hasNextPage) {
      return { rollup, complete }
    }
    const cursor = contexts.pageInfo.endCursor
    if (!cursor || cursors.has(cursor) || cursors.size >= 19) {
      return undefined
    }
    cursors.add(cursor)
    const page = await readQuery(repository, options, CHECKS_QUERY, [
      '-F',
      `number=${number}`,
      '-f',
      `checksCursor=${cursor}`
    ])
    if (page.failure) {
      throw page.failure.error
    }
    const parsed = checksEnvelopeSchema.safeParse(page.payload)
    const pr =
      parsed.success && !parsed.data.errors?.length ? parsed.data.data.repository.pullRequest : null
    const next = pr?.commits.nodes[0]?.commit
    if (pr?.number !== number || !next?.statusCheckRollup || next.oid !== commit?.oid) {
      return undefined
    }
    contexts = next.statusCheckRollup.contexts
  }
}

export async function parsePullRequestSidebarResponse(
  repository: GitHubApiRepository,
  number: number,
  options: GhExecOptions,
  response: PullRequestSidebarResponse
): Promise<PullRequestLookupData | null | undefined> {
  const missing = missingEnvelopeSchema.safeParse(response.payload)
  if (
    missing.success &&
    missing.data.errors?.length &&
    missing.data.errors.every(
      ({ type, path }) =>
        type === 'NOT_FOUND' &&
        path?.length === 2 &&
        path[0] === 'repository' &&
        path[1] === 'pullRequest'
    )
  ) {
    return null
  }
  const parsed = envelopeSchema.safeParse(response.payload)
  if (!parsed.success) {
    if (response.failure) {
      throw response.failure.error
    }
    return undefined
  }
  const envelope = parsed.data
  const stackErrors = envelope.errors ?? []
  if (
    stackErrors.some(
      ({ path }) =>
        path?.[0] !== 'repository' ||
        path[1] !== 'pullRequest' ||
        (path[2] !== 'stack' && path[2] !== 'stackEntry')
    )
  ) {
    if (response.failure) {
      throw response.failure.error
    }
    return undefined
  }
  const pr = envelope.data.repository.pullRequest
  if (pr.number !== number) {
    return undefined
  }
  const commit = pr.commits.nodes[0]?.commit
  const checks = await completeCheckRollup(repository, number, options, commit)
  if (!checks) {
    return undefined
  }
  const stack = stackSchema.safeParse(pr.stack)
  const entry = stackEntrySchema.safeParse(pr.stackEntry)
  const validStack = stack.success && entry.success && entry.data.position <= stack.data.size
  const stackMetadataChecked =
    stackErrors.length === 0 && ((pr.stack === null && pr.stackEntry === null) || validStack)
  const { commits: _commits, stackEntry: _stackEntry, ...metadata } = pr
  return {
    ...metadata,
    baseRefOid: pr.baseRefOid ?? undefined,
    headRefOid: pr.headRefOid ?? undefined,
    statusCheckRollup: checks.rollup,
    checksUnavailable: !checks.complete || commit?.oid !== pr.headRefOid,
    checksAccountBlockerChecked: true,
    stackMetadataChecked,
    stack:
      stackMetadataChecked && validStack
        ? {
            number: stack.data.number,
            size: stack.data.size,
            position: entry.data.position,
            baseRefName: stack.data.baseRefName
          }
        : undefined
  }
}
