import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import {
  isMobileHostedReviewCommitFailure,
  runMobileHostedReviewCreateIntent
} from './mobile-hosted-review-create-intent-runner'
import {
  ELIGIBILITY_METHODS,
  gitEntry,
  gitStatusReply,
  noConfiguredBase,
  reviewEligibility,
  sentMethods
} from './mobile-hosted-review.test-fixture'

const done = () => rpcOk({ success: true })
const statusOf = (...entries: unknown[]) => rpcOk(gitStatusReply(entries))
const eligibility = (overrides: Parameters<typeof reviewEligibility>[0] = {}) =>
  rpcOk(
    reviewEligibility({
      title: 'Ship mobile PR create',
      body: 'Generated body',
      // Accepted no-review lookup, so Create / Push & Create is allowed unless overridden.
      reviewLookupOutcome: 'not_found',
      ...overrides
    })
  )

function run(responses: Parameters<typeof rpcTestClient>[0], commitMessage?: string) {
  const client = rpcTestClient(responses)
  const progress: string[] = []
  const result = runMobileHostedReviewCreateIntent(client, 'repo-1::/tmp/wt', {
    branch: 'feature/x',
    title: 'feature/x',
    status: null,
    commitMessage,
    onProgress: (step) => progress.push(step)
  })
  return { client, progress, result }
}

describe('runMobileHostedReviewCreateIntent', () => {
  it('prepares the branch and creates the hosted review in one flow', async () => {
    const { client, progress, result } = run([
      statusOf(gitEntry('unstaged')),
      done(),
      statusOf(gitEntry('staged')),
      rpcOk({ success: true, message: 'Ship mobile PR create' }),
      done(),
      rpcOk(gitStatusReply([], { hasUpstream: true, ahead: 1, behind: 0 })),
      ...noConfiguredBase(),
      eligibility({ canCreate: false, blockedReason: 'needs_push', nextAction: 'push' }),
      done(),
      statusOf(),
      ...noConfiguredBase(),
      eligibility(),
      rpcOk({ ok: true, number: 42, url: 'https://github.com/o/r/pull/42' }),
      rpcOk({ worktree: { linkedPR: 42 } })
    ])

    await expect(result).resolves.toEqual(
      expect.objectContaining({
        ok: true,
        committed: true,
        url: 'https://github.com/o/r/pull/42'
      })
    )
    expect(progress).toEqual([
      'staging',
      'generating_commit_message',
      'committing',
      'pushing',
      'creating_review'
    ])
    expect(sentMethods(client)).toEqual([
      'git.status',
      'git.bulkStage',
      'git.status',
      'git.generateCommitMessage',
      'git.commit',
      'git.status',
      ...ELIGIBILITY_METHODS,
      'git.push',
      'git.status',
      ...ELIGIBILITY_METHODS,
      'hostedReview.create',
      'worktree.set'
    ])
  })

  it('does not create when eligibility remains blocked', async () => {
    const { client, result } = run([
      statusOf(),
      ...noConfiguredBase(),
      eligibility({ canCreate: false, blockedReason: 'auth_required', nextAction: 'authenticate' })
    ])

    await expect(result).resolves.toEqual({
      ok: false,
      error: 'Authenticate before creating a pull request.',
      committed: false,
      status: expect.objectContaining({ entries: [] })
    })
    expect(sentMethods(client)).toEqual(['git.status', ...ELIGIBILITY_METHODS])
  })

  it('reports committed work when creation fails after the automatic commit', async () => {
    const { result } = run(
      [
        statusOf(gitEntry('staged')),
        done(),
        statusOf(),
        ...noConfiguredBase(),
        eligibility(),
        rpcOk({ ok: false, code: 'validation', error: 'Create PR failed: bad base' })
      ],
      'Use my message'
    )

    await expect(result).resolves.toEqual({
      ok: false,
      error: 'Create PR failed: bad base',
      committed: true,
      status: expect.objectContaining({ entries: [] })
    })
  })
})

describe('the base a created review targets', () => {
  // Like the real host: a submitted base is echoed back, and null means the repo default.
  function createOn(worktree: RpcResponse, worktreeBaseRef: string | null) {
    return run((method, params) => {
      switch (method) {
        case 'git.status':
          return statusOf()
        case 'worktree.show':
          return worktree
        case 'repo.list':
          return rpcOk({ repos: [{ id: 'repo-1', worktreeBaseRef }] })
        case 'hostedReview.getCreationEligibility': {
          const { base } = z.object({ base: z.string().nullable() }).parse(params)
          return eligibility({ defaultBaseRef: base ?? 'origin/main' })
        }
        case 'hostedReview.create':
          return rpcOk({ ok: true, number: 42, url: 'https://github.com/o/r/pull/42' })
        default:
          return done()
      }
    })
  }

  it.each([
    {
      name: 'the workspace base over the repo worktree base',
      worktree: rpcOk({ worktree: { baseRef: 'origin/develop' } }),
      repoBase: 'origin/release',
      base: 'develop',
      baseRef: 'origin/develop'
    },
    {
      name: 'the repo worktree base when the workspace has none',
      worktree: rpcOk({ worktree: {} }),
      repoBase: 'origin/develop',
      base: 'develop',
      baseRef: 'origin/develop'
    },
    {
      name: 'the host default when no base can be read',
      worktree: rpcFail('old host'),
      repoBase: null,
      base: 'main',
      baseRef: 'origin/main'
    }
  ])('is $name', async ({ worktree, repoBase, base, baseRef }) => {
    const { client, result } = createOn(worktree, repoBase)

    await expect(result).resolves.toMatchObject({ ok: true })
    const sent = new Map(client.sendRequest.mock.calls.map(([method, params]) => [method, params]))
    expect(sent.get('hostedReview.create')).toMatchObject({ base })
    // The workspace keeps the remote-qualified ref; a bare name needs a local branch to compare.
    expect(sent.get('worktree.set')).toMatchObject({ baseRef, linkedPR: 42 })
  })
})

describe('isMobileHostedReviewCommitFailure', () => {
  it('only treats failed commit attempts as commit failures', () => {
    const failed = (
      committed: boolean,
      entries: unknown[],
      stage: 'committing' | 'staging',
      error: string
    ) =>
      isMobileHostedReviewCommitFailure(
        { ok: false, error, committed, status: gitStatusReply(entries) },
        stage
      )

    expect(failed(false, [gitEntry('staged')], 'committing', 'lint-staged failed')).toBe(true)
    expect(failed(true, [], 'committing', 'Authenticate before creating a pull request.')).toBe(
      false
    )
    expect(failed(false, [gitEntry('unstaged')], 'staging', 'Failed to stage changes')).toBe(false)
  })
})
