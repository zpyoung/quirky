import { describe, expect, it } from 'vitest'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { markRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import {
  isMobileHostedReviewCommitFailure,
  runMobileHostedReviewCreateIntent
} from './mobile-hosted-review-create-intent-runner'
import {
  gitEntry,
  gitStatusReply,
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
      eligibility({ canCreate: false, blockedReason: 'needs_push', nextAction: 'push' }),
      done(),
      statusOf(),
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
      'hostedReview.getCreationEligibility',
      'git.push',
      'git.status',
      'hostedReview.getCreationEligibility',
      'hostedReview.create',
      'worktree.set'
    ])
  })

  it('does not create when eligibility remains blocked', async () => {
    const { client, result } = run([
      statusOf(),
      eligibility({ canCreate: false, blockedReason: 'auth_required', nextAction: 'authenticate' })
    ])

    await expect(result).resolves.toEqual({
      ok: false,
      error: 'Authenticate before creating a pull request.',
      committed: false,
      status: expect.objectContaining({ entries: [] })
    })
    expect(sentMethods(client)).toEqual(['git.status', 'hostedReview.getCreationEligibility'])
  })

  it('reports committed work when creation fails after the automatic commit', async () => {
    const { result } = run(
      [
        statusOf(gitEntry('staged')),
        done(),
        statusOf(),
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

  it('does not report a commit the host never confirmed as a failed commit', async () => {
    const { client, result } = run(
      (method) =>
        method === 'git.status'
          ? statusOf(gitEntry('staged'))
          : Promise.reject(markRpcDeliveryUnknown(new Error(`Request timed out: ${method}`))),
      'Use my message'
    )

    const outcome = await result
    expect(outcome).toMatchObject({ ok: false, commitMessage: 'Use my message' })
    expect(isMobileHostedReviewCommitFailure(outcome, 'committing')).toBe(false)
    expect(sentMethods(client)).toEqual(['git.status', 'git.commit'])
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
