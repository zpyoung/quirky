import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { githubMocks, reply, ACME, QUIRKY_DOTCOM } from './github-client-fixture'

import { getPRComments } from './client/fetch/get-pr-comments'
import { setPRCommentReaction } from './client/update/pr-comment-reaction'
import { resetGraphQLRateLimitGuardMocks } from './client-test-harness'
import type { RateLimitGuardResult } from './client-test-mocks'

const { ghExecFileAsyncMock, getOwnerRepoMock, rateLimitGuardMock, noteRateLimitSpendMock } =
  githubMocks

const EMPTY_PAGE = { stdout: '[]' }
const restComment = (repo: string) => ({
  id: 10,
  user: { login: 'octo', avatar_url: 'https://avatar', type: 'User' },
  body: 'top-level',
  created_at: '2026-04-01T00:00:00Z',
  html_url: `https://github.com/${repo}/pull/7#issuecomment-10`
})
const reaction = (content: string, totalCount: number, viewerHasReacted: boolean) => [
  { content, viewerHasReacted, reactors: { totalCount } }
]
const pullRequestReply = (pullRequest: Record<string, unknown>) =>
  reply({ data: { repository: { pullRequest } } })
const blockGraphQLBudget = (): void => {
  rateLimitGuardMock.mockImplementation(((bucket: string) =>
    bucket === 'graphql'
      ? { blocked: true, remaining: 4, limit: 5000, resetAt: 1_800_000_000 }
      : { blocked: false }) as () => RateLimitGuardResult)
}

describe('GitHub GraphQL rate-limit guard', () => {
  beforeEach(() => {
    resetGraphQLRateLimitGuardMocks(githubMocks)
  })

  afterEach(() => vi.restoreAllMocks())

  it('skips PR review-thread GraphQL fetch while preserving REST comments', async () => {
    blockGraphQLBudget()
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock
      .mockResolvedValueOnce(reply([restComment('acme/widgets')]))
      .mockResolvedValueOnce(EMPTY_PAGE)

    const comments = await getPRComments('/repo-root', 7)

    expect(comments).toHaveLength(1)
    expect(comments[0].body).toBe('top-level')
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(2)
    expect(ghExecFileAsyncMock.mock.calls.some((call) => call[0][1] === 'graphql')).toBe(false)
    expect(noteRateLimitSpendMock).not.toHaveBeenCalledWith('graphql')
  })

  it('maps review summary reaction subjects from GraphQL', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock
      .mockResolvedValueOnce(
        pullRequestReply({
          reviewThreads: { nodes: [] },
          comments: { nodes: [] },
          reviews: {
            nodes: [
              {
                id: 'PRR_44',
                databaseId: 44,
                author: {
                  __typename: 'Bot',
                  login: 'coderabbitai',
                  avatarUrl: 'https://avatar'
                },
                body: 'Automated review summary',
                createdAt: '2026-04-01T00:00:00Z',
                url: 'https://github.com/acme/widgets/pull/7#pullrequestreview-44',
                reactionGroups: reaction('ROCKET', 2, true)
              }
            ]
          }
        })
      )
      .mockResolvedValueOnce(EMPTY_PAGE)
      .mockResolvedValueOnce(EMPTY_PAGE)

    await expect(getPRComments('/repo-root', 7)).resolves.toEqual([
      expect.objectContaining({
        id: 44,
        reactionSubjectId: 'PRR_44',
        isBot: true,
        reactions: [{ content: 'rocket', count: 2, viewerHasReacted: true }]
      })
    ])
    expect(ghExecFileAsyncMock.mock.calls[0]?.[0]).toEqual(
      expect.arrayContaining([expect.stringContaining('reviews(first: 100)')])
    )
  })

  it('uses explicit PR repo for comments when a fork PR is discovered', async () => {
    blockGraphQLBudget()
    ghExecFileAsyncMock
      .mockResolvedValueOnce(reply([restComment('stablyai/quirky')]))
      .mockResolvedValueOnce(EMPTY_PAGE)

    await getPRComments('/repo-root', 7, { prRepo: QUIRKY_DOTCOM }, undefined)

    expect(getOwnerRepoMock).not.toHaveBeenCalled()
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      1,
      ['api', '--cache', '60s', 'repos/stablyai/quirky/issues/7/comments?per_page=100'],
      { cwd: '/repo-root', host: 'github.com' }
    )
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      2,
      ['api', '--cache', '60s', 'repos/stablyai/quirky/pulls/7/reviews?per_page=100'],
      { cwd: '/repo-root', host: 'github.com' }
    )
  })

  it('returns GraphQL reaction subjects and viewer state for PR comments', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock
      .mockResolvedValueOnce(
        pullRequestReply({
          comments: {
            nodes: [
              {
                id: 'IC_1',
                databaseId: 10,
                author: { login: 'octo', avatarUrl: '', __typename: 'User' },
                body: 'Issue comment',
                createdAt: '2026-04-01T00:00:00Z',
                url: 'https://example.test/issue-comment',
                reactionGroups: reaction('THUMBS_UP', 2, true)
              }
            ]
          },
          reviewThreads: {
            nodes: [
              {
                id: 'PRRT_1',
                isResolved: false,
                line: 4,
                startLine: null,
                originalLine: 4,
                originalStartLine: null,
                comments: {
                  nodes: [
                    {
                      id: 'PRRC_1',
                      databaseId: 11,
                      author: { login: 'reviewer', avatarUrl: '', __typename: 'User' },
                      body: 'Inline comment',
                      createdAt: '2026-04-01T00:01:00Z',
                      url: 'https://example.test/review-comment',
                      path: 'src/app.ts',
                      reactionGroups: reaction('EYES', 1, false)
                    }
                  ]
                }
              }
            ]
          }
        })
      )
      .mockResolvedValueOnce(EMPTY_PAGE)
      .mockResolvedValueOnce(EMPTY_PAGE)

    const comments = await getPRComments('/repo-root', 7, {
      prRepo: { ...ACME, host: 'github.com' }
    })

    expect(comments).toEqual([
      expect.objectContaining({
        id: 10,
        reactionSubjectId: 'IC_1',
        reactions: [{ content: '+1', count: 2, viewerHasReacted: true }]
      }),
      expect.objectContaining({
        id: 11,
        reactionSubjectId: 'PRRC_1',
        reactions: [{ content: 'eyes', count: 1, viewerHasReacted: false }]
      })
    ])
  })

  it('adds and removes PR comment reactions through GraphQL', async () => {
    getOwnerRepoMock.mockResolvedValue(ACME)
    ghExecFileAsyncMock.mockResolvedValue({ stdout: '{}', stderr: '' })

    await expect(setPRCommentReaction('/repo-root', 'IC_1', '+1', true)).resolves.toBe(true)
    await expect(setPRCommentReaction('/repo-root', 'PRRC_1', 'eyes', false)).resolves.toBe(true)

    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      1,
      expect.arrayContaining(['subjectId=IC_1', 'content=THUMBS_UP']),
      expect.any(Object)
    )
    expect(ghExecFileAsyncMock.mock.calls[0]?.[0].join(' ')).toContain('addReaction')
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      2,
      expect.arrayContaining(['subjectId=PRRC_1', 'content=EYES']),
      expect.any(Object)
    )
    expect(ghExecFileAsyncMock.mock.calls[1]?.[0].join(' ')).toContain('removeReaction')
    expect(noteRateLimitSpendMock).toHaveBeenCalledTimes(2)
  })
})
