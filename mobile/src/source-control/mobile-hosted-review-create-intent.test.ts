import { describe, expect, it } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import { prepareMobileHostedReviewCreateIntent } from './mobile-hosted-review-create-intent'
import {
  ELIGIBILITY_METHODS,
  gitEntry,
  gitStatusReply,
  noConfiguredBase,
  reviewEligibility,
  sentMethods
} from './mobile-hosted-review.test-fixture'

const conflicted = {
  path: 'conflicted.ts',
  status: 'modified',
  area: 'unstaged',
  conflictStatus: 'unresolved'
}
const done = () => rpcOk({ success: true })
const statusOf = (...entries: unknown[]) => rpcOk(gitStatusReply(entries))
const eligibility = (overrides: Parameters<typeof reviewEligibility>[0]) =>
  rpcOk(reviewEligibility({ title: 'feature/x', ...overrides }))
const withEntry = (fields: Record<string, unknown>) =>
  expect.objectContaining({ entries: [expect.objectContaining(fields)] })

function prepare(responses: RpcResponse[], commitMessage?: string) {
  const client = rpcTestClient(responses)
  const progress: string[] = []
  const result = prepareMobileHostedReviewCreateIntent(client, 'repo-1::/tmp/wt', {
    branch: 'feature/x',
    title: 'feature/x',
    status: null,
    commitMessage,
    onProgress: (step) => progress.push(step)
  })
  return { client, progress, result }
}

describe('prepareMobileHostedReviewCreateIntent', () => {
  it('stages, generates a commit, commits, pushes, then returns an eligible prefill', async () => {
    const { client, progress, result } = prepare([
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
      eligibility({})
    ])

    await expect(result).resolves.toEqual({
      ok: true,
      committed: true,
      status: expect.objectContaining({
        entries: [],
        upstreamStatus: { hasUpstream: true, ahead: 0, behind: 0 }
      }),
      prefill: expect.objectContaining({ canCreate: true, blockedReason: null })
    })
    expect(progress).toEqual(['staging', 'generating_commit_message', 'committing', 'pushing'])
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
      ...ELIGIBILITY_METHODS
    ])
  })

  it('uses a provided commit message instead of generating one', async () => {
    const { client, result } = prepare(
      [statusOf(gitEntry('staged')), done(), statusOf(), ...noConfiguredBase(), eligibility({})],
      'Use my draft'
    )

    await expect(result).resolves.toEqual(expect.objectContaining({ ok: true, committed: true }))
    expect(sentMethods(client)).toEqual([
      'git.status',
      'git.commit',
      'git.status',
      ...ELIGIBILITY_METHODS
    ])
    expect(client.sendRequest.mock.calls[1][1]).toEqual({
      worktree: 'id:repo-1::/tmp/wt',
      message: 'Use my draft'
    })
  })

  it('blocks when refreshed status loses its branch during staging', async () => {
    const { client, result } = prepare([
      statusOf(gitEntry('unstaged')),
      done(),
      rpcOk({ ...gitStatusReply([gitEntry('staged')]), branch: null })
    ])

    const settled = await result
    expect(settled).toEqual({
      ok: false,
      error: 'Branch changed while preparing the pull request.',
      committed: false,
      status: withEntry({ area: 'staged' })
    })
    expect(settled.status?.branch).toBeUndefined()
    expect(sentMethods(client)).toEqual(['git.status', 'git.bulkStage', 'git.status'])
  })

  it.each<{
    name: string
    responses: RpcResponse[]
    commitMessage?: string
    outcome: Record<string, unknown>
    methods: string[]
  }>([
    {
      name: 'preserves the status refresh error after staging instead of reporting a branch change',
      responses: [
        statusOf(gitEntry('unstaged')),
        done(),
        rpcFail('Desktop disconnected while refreshing status')
      ],
      outcome: {
        error: 'Desktop disconnected while refreshing status',
        committed: false,
        status: withEntry({ area: 'unstaged' })
      },
      methods: ['git.status', 'git.bulkStage', 'git.status']
    },
    {
      name: 'reports refresh failures after a successful commit without hiding that commit happened',
      responses: [statusOf(gitEntry('staged')), done(), rpcFail('Unable to refresh after commit')],
      commitMessage: 'Use my message',
      outcome: {
        error: 'Unable to refresh after commit',
        committed: true,
        status: withEntry({ area: 'staged' })
      },
      methods: ['git.status', 'git.commit', 'git.status']
    },
    {
      name: 'returns an actionable error when commit message generation fails',
      responses: [
        statusOf(gitEntry('staged')),
        rpcOk({ success: false, error: 'no model configured' })
      ],
      outcome: {
        error: 'Could not generate a commit message. Add one in Source Control, then retry.',
        committed: false,
        status: withEntry({ area: 'staged' })
      },
      methods: ['git.status', 'git.generateCommitMessage']
    },
    {
      name: 'returns the attempted commit message and staged snapshot when commit fails',
      responses: [
        statusOf(gitEntry('unstaged')),
        done(),
        statusOf(gitEntry('staged')),
        rpcOk({ success: true, message: 'Generated mobile commit' }),
        rpcOk({ success: false, error: 'lint-staged failed' })
      ],
      outcome: {
        error: 'lint-staged failed',
        committed: false,
        commitMessage: 'Generated mobile commit',
        status: withEntry({ area: 'staged' })
      },
      methods: [
        'git.status',
        'git.bulkStage',
        'git.status',
        'git.generateCommitMessage',
        'git.commit'
      ]
    },
    {
      name: 'blocks unresolved conflicts before attempting a commit',
      responses: [statusOf(gitEntry('staged'), conflicted)],
      commitMessage: 'Use my message',
      outcome: {
        error: 'Resolve conflicts before creating a pull request.',
        committed: false,
        status: expect.objectContaining({
          entries: expect.arrayContaining([expect.objectContaining({ path: 'conflicted.ts' })])
        })
      },
      methods: ['git.status']
    }
  ])('$name', async ({ responses, commitMessage, outcome, methods }) => {
    const { client, result } = prepare(responses, commitMessage)

    await expect(result).resolves.toEqual({ ok: false, ...outcome })
    expect(sentMethods(client)).toEqual(methods)
  })
})
