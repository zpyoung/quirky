import { describe, expect, it, vi } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { mobileRepoSelectorFromWorktreeId } from '../source-control/mobile-pr-create'
import type { z } from 'zod'
import type { PRInfo } from '../../../src/shared/github/pull-request-types'
import {
  buildGithubPrParams,
  fetchAssignableUsers,
  fetchGithubRepoSlug,
  fetchHostedReviewForBranch,
  fetchPRCheckDetails,
  fetchPRChecks,
  fetchPRForBranch
} from './github-pr-rpc'
import { githubPrCheckDetailsSchema } from './github-pr-check-reply-schema'
import { assignableUsersSchema, prChecksSchema } from './github-pr-entity-reply-schema'
import {
  githubPrForBranchSchema,
  githubWorkItemDetailsSchema,
  hostedReviewForBranchSchema
} from './github-pr-read-reply-schema'

// Expectations match what the schemas' hand-written parsers answered, except where a case refuses.
function parsed<T>(schema: z.ZodType<T, unknown>, value: unknown): T | null {
  const result = schema.safeParse(value)
  return result.success ? result.data : null
}

function refuses(schema: z.ZodType<unknown, unknown>, value: unknown): boolean {
  return !schema.safeParse(value).success
}

const readForBranch = (value: unknown) => parsed(hostedReviewForBranchSchema, value)
const readWorkItemDetails = (value: unknown) => parsed(githubWorkItemDetailsSchema, value)
const readPRChecks = (value: unknown) => parsed(prChecksSchema, value) ?? []
const readPRCheckDetails = (value: unknown) => parsed(githubPrCheckDetailsSchema, value)
const readAssignableUsers = (value: unknown) => parsed(assignableUsersSchema, value) ?? []

function readPRForBranch(value: unknown): PRInfo | null {
  const outcome = parsed(githubPrForBranchSchema, value)
  return outcome && outcome.kind === 'found' ? outcome.pr : null
}

const WORKTREE_ID = 'repo-42::/path/to/wt'

describe('readForBranch', () => {
  it('parses a valid HostedReviewInfo into provider + PR number', () => {
    const review = {
      provider: 'github',
      number: 7,
      title: 'My PR',
      state: 'open',
      url: 'https://example/7',
      status: 'success',
      updatedAt: '2026-01-01',
      mergeable: 'MERGEABLE'
    }
    expect(readForBranch(review)).toMatchObject({ provider: 'github', number: 7, state: 'open' })
  })

  it('reads the host null as no review, and refuses a non-record', () => {
    expect(readForBranch(null)).toBeNull()
    expect(refuses(hostedReviewForBranchSchema, 'nope')).toBe(true)
  })

  it('returns null when provider or number is unparseable', () => {
    expect(readForBranch({ number: 7 })).toBeNull()
    expect(readForBranch({ provider: 'github' })).toBeNull()
  })

  it('preserves a non-github provider (gate decides, not the parser)', () => {
    expect(readForBranch({ provider: 'gitlab', number: 3 })).toMatchObject({
      provider: 'gitlab',
      number: 3
    })
  })
})

describe('readPRForBranch', () => {
  it('parses a valid PR record', () => {
    const pr = {
      number: 12,
      title: 'Feature',
      state: 'open',
      url: 'u',
      checksStatus: 'success',
      updatedAt: 'now',
      mergeable: 'MERGEABLE'
    }
    expect(readPRForBranch(pr)).toMatchObject({
      number: 12,
      state: 'open',
      checksStatus: 'success'
    })
  })

  it('returns null for null result', () => {
    expect(readPRForBranch(null)).toBeNull()
  })

  it('narrows without throwing on missing/extra fields, dropping unknowns', () => {
    const parsed = readPRForBranch({ number: 5, state: 'closed', bogus: { deep: 1 } })
    expect(parsed).toMatchObject({ number: 5, state: 'closed', title: '' })
    expect(parsed).not.toHaveProperty('bogus')
  })

  it('returns null when number/state is missing', () => {
    expect(readPRForBranch({ state: 'open' })).toBeNull()
    expect(readPRForBranch({ number: 1 })).toBeNull()
  })

  it('parses prRepo and mergeMethodSettings when present', () => {
    const prRepo = { owner: 'forkOwner', repo: 'forkRepo', host: 'github.acme.test' }
    const mergeMethodSettings = {
      defaultMethod: 'squash',
      allowedMethods: { merge: false, squash: true, rebase: true }
    }
    const parsed = readPRForBranch({ number: 3, state: 'open', prRepo, mergeMethodSettings })
    expect(parsed?.prRepo).toEqual(prRepo)
    expect(parsed?.mergeMethodSettings).toEqual(mergeMethodSettings)
  })

  it('drops a malformed prRepo / mergeMethodSettings without throwing', () => {
    const parsed = readPRForBranch({
      number: 3,
      state: 'open',
      prRepo: { owner: 'onlyOwner' },
      mergeMethodSettings: { allowedMethods: {} }
    })
    expect(parsed?.prRepo).toBeUndefined()
    expect(parsed?.mergeMethodSettings).toBeUndefined()
  })
})

const openPr = { id: 'n', type: 'pr', number: 1, state: 'open' }

describe('readWorkItemDetails', () => {
  it('parses state/title/author/base+head/reviewRequests/latestReviews', () => {
    const parsed = readWorkItemDetails({
      item: {
        id: 'n1',
        type: 'pr',
        number: 9,
        title: 'T',
        state: 'open',
        url: 'u',
        author: 'octo',
        baseRefName: 'main',
        branchName: 'feat',
        reviewRequests: [{ login: 'rev1', name: 'Rev One', avatarUrl: 'a' }],
        latestReviews: [{ login: 'rev2', state: 'APPROVED' }]
      },
      body: 'body',
      headSha: 'abc',
      baseSha: 'def'
    })
    expect(parsed?.item.author).toBe('octo')
    expect(parsed?.item.baseRefName).toBe('main')
    expect(parsed?.item.reviewRequests).toEqual([
      { login: 'rev1', name: 'Rev One', avatarUrl: 'a' }
    ])
    expect(parsed?.item.latestReviews).toEqual([
      { login: 'rev2', state: 'APPROVED', avatarUrl: null }
    ])
    expect(parsed?.headSha).toBe('abc')
  })

  it.each([
    [
      'skips malformed latestReviews entries without being fatal',
      [{ login: 'ok' }, 42, {}],
      { login: 'ok', state: null, avatarUrl: null }
    ],
    [
      'accepts raw gh latestReviews author.login nesting',
      [{ author: { login: 'coderabbitai', avatarUrl: 'https://a' }, state: 'COMMENTED' }],
      { login: 'coderabbitai', state: 'COMMENTED', avatarUrl: 'https://a' }
    ]
  ])('%s', (_name, latestReviews, review) => {
    const parsed = readWorkItemDetails({ item: { ...openPr, latestReviews } })
    expect(parsed?.item.latestReviews).toEqual([review])
  })

  it('returns null when item is unparseable', () => {
    expect(readWorkItemDetails({ item: { number: 1 } })).toBeNull()
    // `null` stays a value: the host sends it when the work item is gone.
    expect(readWorkItemDetails(null)).toBeNull()
  })

  it('refuses a details payload that is not a record at all', () => {
    expect(refuses(githubWorkItemDetailsSchema, 'nope')).toBe(true)
  })
})

describe('readPRChecks', () => {
  it('parses an array of mixed pending/completed checks', () => {
    const parsed = readPRChecks([
      { name: 'build', status: 'completed', conclusion: 'success', url: 'u1' },
      { name: 'test', status: 'in_progress', conclusion: null, url: null }
    ])
    expect(parsed).toHaveLength(2)
    expect(parsed[0]).toMatchObject({ name: 'build', status: 'completed', conclusion: 'success' })
    expect(parsed[1]).toMatchObject({ name: 'test', status: 'in_progress', conclusion: null })
  })

  it('refuses a non-array where main answered an empty check list', () => {
    expect(refuses(prChecksSchema, null)).toBe(true)
    expect(refuses(prChecksSchema, {})).toBe(true)
  })

  it('skips bad entries instead of throwing', () => {
    const parsed = readPRChecks([
      { name: 'ok', status: 'queued', conclusion: null, url: null },
      7,
      {}
    ])
    expect(parsed).toHaveLength(1)
    expect(parsed[0]?.name).toBe('ok')
  })

  it('coerces an unknown conclusion to null (pending check renders as pending, not failure)', () => {
    const parsed = readPRChecks([
      { name: 'c', status: 'in_progress', conclusion: 'weird', url: null }
    ])
    expect(parsed[0]?.conclusion).toBeNull()
  })
})

describe('readPRCheckDetails', () => {
  it('parses valid details including annotations and jobs', () => {
    const parsed = readPRCheckDetails({
      name: 'CI',
      status: 'completed',
      conclusion: 'failure',
      annotations: [{ message: 'boom', path: 'a.ts', startLine: 1, endLine: 2 }, 'bad'],
      jobs: [{ name: 'job1', steps: [{ name: 'step1' }, 99] }]
    })
    expect(parsed?.name).toBe('CI')
    expect(parsed?.annotations).toHaveLength(1)
    expect(parsed?.jobs[0]?.steps).toHaveLength(1)
  })

  it('answers null for a run with no name, and refuses a non-record', () => {
    expect(readPRCheckDetails({ status: 'x' })).toBeNull()
    expect(refuses(githubPrCheckDetailsSchema, 7)).toBe(true)
    // `null` stays a value: the host sends it for a check run it has no details for.
    expect(readPRCheckDetails(null)).toBeNull()
  })
})

describe('readAssignableUsers', () => {
  it('parses users and skips entries without a login', () => {
    const parsed = readAssignableUsers([
      { login: 'a', name: 'A', avatarUrl: 'av' },
      { name: 'no login' },
      'bad'
    ])
    expect(parsed).toEqual([{ login: 'a', name: 'A', avatarUrl: 'av' }])
  })

  it('reads an empty list, and refuses the absent one main read as empty', () => {
    expect(readAssignableUsers([])).toEqual([])
    expect(refuses(assignableUsersSchema, undefined)).toBe(true)
  })
})

describe('buildGithubPrParams — method-aware prRepo / headSha', () => {
  const fork = { owner: 'forkOwner', repo: 'forkRepo', host: 'github.acme.test' }
  const build = (method: string, options?: Parameters<typeof buildGithubPrParams>[3]) =>
    buildGithubPrParams(method, WORKTREE_ID, { prNumber: 1 }, options)

  it('reuses mobileRepoSelectorFromWorktreeId for the repo selector', () => {
    const params = build('github.prChecks')
    expect(params.repo).toBe(mobileRepoSelectorFromWorktreeId(WORKTREE_ID))
    expect(params.repo).toBe('id:repo-42')
  })

  it.each([
    'github.prChecks',
    'github.prCheckDetails',
    'github.rerunPRChecks',
    'github.resolveReviewThread',
    'github.setPRFileViewed',
    'github.updatePRState',
    'github.requestPRReviewers',
    'github.removePRReviewers',
    'github.mergePR',
    'github.setPRAutoMerge',
    'github.updatePRTitle',
    'github.prComments',
    'github.prFileContents',
    'github.addPRReviewComment',
    'github.addIssueComment',
    'github.addPRReviewCommentReply'
  ])('attaches prRepo for %s', (method) => {
    expect(build(method, { prRepo: fork }).prRepo).toEqual(fork)
  })

  it.each(['github.repoSlug', 'github.prForBranch', 'github.listAssignableUsers'])(
    'omits prRepo for %s',
    (method) => {
      expect(build(method, { prRepo: fork })).not.toHaveProperty('prRepo')
    }
  )

  it('forwards headSha only to github.prChecks', () => {
    expect(build('github.prChecks', { headSha: 'sha123' }).headSha).toBe('sha123')
    expect(
      buildGithubPrParams('github.prCheckDetails', WORKTREE_ID, {}, { headSha: 'sha123' })
    ).not.toHaveProperty('headSha')
  })

  it('does not attach prRepo/headSha when not supplied', () => {
    const params = build('github.prChecks')
    expect(params).not.toHaveProperty('prRepo')
    expect(params).not.toHaveProperty('headSha')
  })
})

function replying(result: unknown) {
  return rpcTestClient([rpcOk(result)])
}

function sentRequest(client: ReturnType<typeof rpcTestClient>) {
  const [method, params] = client.sendRequest.mock.calls[0]!
  return { method, params }
}

describe('fetch wrappers', () => {
  it('fetchHostedReviewForBranch sends linkedGitHubPR + reuses repo selector', async () => {
    const client = replying({ provider: 'github', number: 4 })
    const out = await fetchHostedReviewForBranch(client, WORKTREE_ID, {
      branch: 'feat',
      linkedGitHubPR: 4
    })
    expect(out).toMatchObject({ ok: true, result: { provider: 'github', number: 4 } })
    expect(sentRequest(client)).toMatchObject({
      method: 'hostedReview.forBranch',
      params: { repo: 'id:repo-42', branch: 'feat', linkedGitHubPR: 4 }
    })
  })

  it('fetchPRForBranch threads linkedPRNumber as authoritative resolver', async () => {
    const client = replying({ kind: 'found', pr: { number: 4, state: 'merged' }, fetchedAt: 1 })
    const out = await fetchPRForBranch(client, WORKTREE_ID, { branch: 'feat', linkedPRNumber: 4 })
    expect(out).toMatchObject({ ok: true, result: { number: 4, state: 'merged' } })
    const { method, params } = sentRequest(client)
    expect(method).toBe('github.prForBranch')
    expect(params).toMatchObject({ branch: 'feat', linkedPRNumber: 4 })
    expect(params).not.toHaveProperty('prRepo')
  })

  it('fetchPRForBranch preserves legacy flat responses', async () => {
    const out = await fetchPRForBranch(replying({ number: 4, state: 'open' }), WORKTREE_ID, {
      branch: 'feat'
    })
    expect(out).toMatchObject({ ok: true, result: { number: 4, state: 'open' } })
  })

  it.each([
    [
      'maps a classified no-pr response to null',
      { kind: 'no-pr', fetchedAt: 1 },
      { ok: true, result: null }
    ],
    [
      'propagates classified upstream errors',
      {
        kind: 'upstream-error',
        errorType: 'network',
        message: 'network unavailable',
        fetchedAt: 1
      },
      { ok: false, error: 'network unavailable' }
    ]
  ])('fetchPRForBranch %s', async (_name, reply, outcome) => {
    await expect(
      fetchPRForBranch(replying(reply), WORKTREE_ID, { branch: 'feat' })
    ).resolves.toEqual(outcome)
  })

  it('fetchPRChecks forwards headSha + prRepo', async () => {
    const client = replying([])
    const args = { prNumber: 9, headSha: 'sha1', prRepo: { owner: 'o', repo: 'r' } }
    await fetchPRChecks(client, WORKTREE_ID, args)
    expect(sentRequest(client)).toMatchObject({ method: 'github.prChecks', params: args })
  })

  it('fetchPRCheckDetails attaches prRepo but never headSha', async () => {
    const client = replying({ name: 'CI' })
    const args = { checkRunId: 3, prRepo: { owner: 'o', repo: 'r' } }
    await fetchPRCheckDetails(client, WORKTREE_ID, args)
    const { params } = sentRequest(client)
    expect(params).toMatchObject(args)
    expect(params).not.toHaveProperty('headSha')
  })

  it('fetchGithubRepoSlug preserves an Enterprise host, and returns null otherwise', async () => {
    const slug = { owner: 'o', repo: 'r', host: 'github.acme.test' }
    await expect(fetchGithubRepoSlug(replying(slug), WORKTREE_ID)).resolves.toEqual({
      ok: true,
      result: slug
    })
    await expect(fetchGithubRepoSlug(replying(null), WORKTREE_ID)).resolves.toEqual({
      ok: true,
      result: null
    })
  })

  it('fetchAssignableUsers returns empty list edge without prRepo', async () => {
    const client = replying([])
    await expect(fetchAssignableUsers(client, WORKTREE_ID)).resolves.toEqual({
      ok: true,
      result: []
    })
    const { method, params } = sentRequest(client)
    expect(method).toBe('github.listAssignableUsers')
    expect(params).not.toHaveProperty('prRepo')
  })

  it('surfaces { ok:false, error } on a failed response', async () => {
    const client = rpcTestClient([rpcFail('permission denied', 'failed')])
    await expect(fetchPRChecks(client, WORKTREE_ID, { prNumber: 1 })).resolves.toEqual({
      ok: false,
      error: 'permission denied'
    })
  })

  it('normalizes a thrown sendRequest into { ok:false, error } (no escaping rejection)', async () => {
    const client = {
      sendRequest: vi.fn(async () => {
        throw new Error('transport closed')
      })
    }
    await expect(fetchPRChecks(client, WORKTREE_ID, { prNumber: 1 })).resolves.toEqual({
      ok: false,
      error: 'transport closed'
    })
  })
})
