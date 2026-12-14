import { it, expect, vi } from 'vitest'
import type { Context, RepositoryResult } from '@quirky/plugin-sdk'
import { workflowRepository } from './workflow-repository'

it('pins workflow waits to reviews in granted repositories and checks leases around every read', async () => {
  const identity = { provider: 'github' as const, repo: 'lab/demo', number: 84 }
  const head = 'a'.repeat(40)
  const inspect = vi.fn<Context['repositoryReviews']['inspect']>(
    async (query): Promise<RepositoryResult> => {
      if (query.kind === 'review') {
        return { state: 'merged', identity, headSha: head }
      }
      return query.kind === 'head' ? { state: 'head', head } : { state: 'yes' }
    }
  )
  const check = vi.fn(async () => {})
  const review = workflowRepository({ inspect }, 'project:demo', ['a'], check)
  expect(await review.byUrl('https://example.org/lab/demo/pull/84')).toMatchObject({
    state: 'unknown'
  })
  expect(await review.branchHead({ repoId: 'other', branch: 'topic' })).toBe('unknown')
  expect(inspect).not.toHaveBeenCalled()
  expect(await review.byUrl('https://github.com/lab/demo/pull/84')).toMatchObject({
    state: 'merged',
    identity
  })
  expect(inspect).toHaveBeenCalledWith({
    kind: 'review',
    projectKey: 'project:demo',
    repoId: 'a',
    branch: 'HEAD',
    headCommit: null,
    known: identity
  })
  expect(await review.byUrl('https://github.com/lab/other/pull/84')).toMatchObject({
    state: 'unknown'
  })
  expect(
    await review.byBranch({
      repoId: 'a',
      branch: 'topic',
      headCommit: head,
      known: { ...identity, number: 52 }
    })
  ).toMatchObject({ state: 'unknown' })
  expect(await review.branchHead({ repoId: 'a', branch: 'topic' })).toEqual({ head })
  expect(await review.containedInBase({ repoId: 'a', commit: head, baseRef: 'main' })).toBe('yes')
  expect(check).toHaveBeenCalledTimes(10)
  check.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('stale_lease'))
  await expect(review.byUrl('https://github.com/lab/demo/pull/84')).rejects.toThrow('stale_lease')
})
