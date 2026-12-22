import { beforeEach, describe, expect, it } from 'vitest'
import {
  githubMocks,
  reply,
  viewPR,
  restPull,
  prViewArgs,
  ACME,
  QUIRKY,
  IN_REPO
} from './github-client-fixture'

import { getPRForBranch } from './client/lookup/get-pr-for-branch'
import { resetPRForBranchMocks } from './client-test-harness'

const {
  ghExecFileAsyncMock,
  getOwnerRepoMock,
  resolvePRRepositoryCandidatesMock,
  gitExecFileAsyncMock
} = githubMocks

const REST_99 = ['api', 'repos/acme/widgets/pulls/99', '--include']
const restStackProbes = () =>
  ghExecFileAsyncMock.mock.calls.filter(([args]) => args[0] === 'api' && args[1]?.includes('/99'))
const repositoryReply = (repository: Record<string, unknown>) => reply({ data: { repository } })

const cleanLinkedPR = viewPR(99, {
  title: 'Linked PR',
  reviewDecision: 'APPROVED',
  mergeStateStatus: 'CLEAN',
  autoMergeRequest: null,
  headRefName: 'feature'
})

describe('getPRForBranch', () => {
  beforeEach(() => {
    resetPRForBranchMocks(githubMocks)
  })

  it('looks up a linked PR number across PR repo candidates', async () => {
    resolvePRRepositoryCandidatesMock.mockResolvedValueOnce({
      candidates: [QUIRKY, { owner: 'fork', repo: 'quirky' }],
      headRepo: { owner: 'fork', repo: 'quirky' }
    })
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: 'linked-head-oid\n', stderr: '' })
    ghExecFileAsyncMock
      .mockRejectedValueOnce(new Error('HTTP 404: Not Found'))
      .mockResolvedValueOnce(
        reply(
          viewPR(99, {
            url: 'https://github.com/fork/quirky/pull/99',
            headRefOid: 'linked-head-oid'
          })
        )
      )

    const pr = await getPRForBranch('/repo-root', 'feature/test', 99)

    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      1,
      prViewArgs(99, 'stablyai/quirky'),
      IN_REPO
    )
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(2, prViewArgs(99, 'fork/quirky'), IN_REPO)
    expect(pr?.prRepo).toEqual({ owner: 'fork', repo: 'quirky' })
  })

  it('prefers exact linked PR lookup when the repo identity is known', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: 'linked-head-oid\n', stderr: '' })
    ghExecFileAsyncMock.mockResolvedValueOnce(
      reply(
        viewPR(99, {
          title: 'Linked PR',
          headRefName: 'someone/fix',
          headRefOid: 'linked-head-oid'
        })
      )
    )

    const pr = await getPRForBranch('/repo-root', 'feature/local-worktree', 99)

    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(2)
    expect(gitExecFileAsyncMock).not.toHaveBeenCalled()
    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(prViewArgs(99, 'acme/widgets'), IN_REPO)
    expect(pr).toMatchObject({
      number: 99,
      title: 'Linked PR',
      state: 'open',
      headSha: 'linked-head-oid'
    })
  })

  it('caches exact REST stack probes across linked PR refreshes', async () => {
    getOwnerRepoMock.mockResolvedValue(ACME)
    ghExecFileAsyncMock.mockImplementation(async (args: string[]) => {
      if (args[0] === 'pr') {
        return reply(viewPR(99, { title: 'Linked PR', headRefName: 'feature' }))
      }
      return reply({ number: 99, title: 'Linked PR', state: 'open', stack: null })
    })

    await getPRForBranch('/repo-root', 'feature', 99)
    await getPRForBranch('/repo-root', 'feature', 99)
    await getPRForBranch('/repo-root', 'feature', 99, 'ssh-1')

    expect(restStackProbes()).toHaveLength(2)
    expect(ghExecFileAsyncMock.mock.calls.filter(([args]) => args[0] === 'pr')).toHaveLength(3)
  })

  it('caches failed REST stack probes across linked PR refreshes', async () => {
    getOwnerRepoMock.mockResolvedValue(ACME)
    ghExecFileAsyncMock.mockImplementation(async (args: string[]) => {
      if (args[0] === 'pr') {
        return reply(viewPR(99, { title: 'Linked PR', headRefName: 'feature' }))
      }
      throw new Error('GitHub is temporarily unavailable')
    })

    await getPRForBranch('/repo-root', 'feature', 99)
    await getPRForBranch('/repo-root', 'feature', 99)

    expect(restStackProbes()).toHaveLength(1)
  })

  it('hydrates repository merge method settings for exact PR lookups', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock
      .mockResolvedValueOnce(
        reply(
          viewPR(99, {
            title: 'Linked PR',
            reviewDecision: 'APPROVED',
            mergeStateStatus: 'CLEAN',
            autoMergeRequest: null,
            headRefName: 'someone/fix',
            headRefOid: 'linked-head-oid'
          })
        )
      )
      .mockResolvedValueOnce(
        repositoryReply({
          viewerDefaultMergeMethod: 'REBASE',
          mergeCommitAllowed: false,
          rebaseMergeAllowed: true,
          squashMergeAllowed: true,
          autoMergeAllowed: true,
          mergeQueue: null
        })
      )

    const pr = await getPRForBranch('/repo-root', 'feature/local-worktree', 99)

    expect(pr?.mergeMethodSettings).toEqual({
      defaultMethod: 'rebase',
      allowedMethods: {
        squash: true,
        merge: false,
        rebase: true
      }
    })
    expect(pr?.mergeQueueRequired).toBe(false)
    expect(pr?.autoMergeAllowed).toBe(true)
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      2,
      expect.arrayContaining([
        'api',
        'graphql',
        '-f',
        'owner=acme',
        '-f',
        'repo=widgets',
        '-f',
        'branch=main'
      ]),
      IN_REPO
    )
  })

  it('isolates viewer-dependent merge metadata across SSH connections', async () => {
    getOwnerRepoMock.mockResolvedValue(ACME)
    let metadataProbe = 0
    ghExecFileAsyncMock.mockImplementation(async (args: string[]) => {
      if (args.includes('graphql')) {
        metadataProbe += 1
        return repositoryReply({ autoMergeAllowed: metadataProbe === 1, mergeQueue: null })
      }
      if (args[0] === 'pr') {
        return reply(cleanLinkedPR)
      }
      return reply({ number: 99, state: 'open', stack: null })
    })

    const firstAccount = await getPRForBranch('/repo-root', 'feature', 99, 'ssh-account-1')
    const secondAccount = await getPRForBranch('/repo-root', 'feature', 99, 'ssh-account-2')

    expect(firstAccount?.autoMergeAllowed).toBe(true)
    expect(secondAccount?.autoMergeAllowed).toBe(false)
    expect(metadataProbe).toBe(2)
  })

  it('treats linked PR metadata as authoritative even when the branch head differs', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: 'current-worktree-head\n', stderr: '' })
    ghExecFileAsyncMock
      .mockResolvedValueOnce(
        reply(viewPR(99, { headRefName: 'someone/other-work', headRefOid: 'stale-linked-head' }))
      )
      .mockResolvedValueOnce(reply([viewPR(42, { headRefOid: 'current-worktree-head' })]))

    const pr = await getPRForBranch('/repo-root', 'feature/test', 99)

    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(2)
    expect(pr?.number).toBe(99)
  })

  it('does not fall back to branch discovery when linked PR metadata is stale', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock
      .mockRejectedValueOnce(new Error('HTTP 404: Not Found'))
      .mockResolvedValueOnce(reply([viewPR(42)]))

    const pr = await getPRForBranch('/repo-root', 'feature/test', 99)

    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(1, prViewArgs(99, 'acme/widgets'), IN_REPO)
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(1)
    expect(pr).toBeNull()
  })

  it.each([
    {
      name: 'returns no PR when linked PR REST fallback also misses',
      graphql: 'GraphQL: could not resolve to PullRequest',
      rest: 'HTTP 404: Not Found'
    },
    {
      name: 'returns no PR when linked PR REST fallback has an unclassified failure',
      graphql: 'GraphQL: server exploded',
      rest: 'HTTP 500: server error'
    },
    {
      name: 'does not continue to branch discovery when linked PR REST fallback is rate limited',
      graphql: 'GraphQL: API rate limit already exceeded',
      rest: 'REST API rate limit already exceeded'
    }
  ])('$name', async ({ graphql, rest }) => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock
      .mockRejectedValueOnce(new Error(graphql))
      .mockRejectedValueOnce(new Error(rest))
      .mockResolvedValueOnce(reply([viewPR(42)]))

    const pr = await getPRForBranch('/repo-root', 'feature/test', 99)

    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(1, prViewArgs(99, 'acme/widgets'), IN_REPO)
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(2, REST_99, IN_REPO)
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(2)
    expect(pr).toBeNull()
  })

  it('uses linked PR number as the source of truth when provided', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock.mockResolvedValueOnce(
      reply(viewPR(77, { headRefName: 'contributor/original' }))
    )

    const pr = await getPRForBranch('/repo-root', 'refs/heads/local-created-from-pr', 77)

    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(2)
    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(prViewArgs(77, 'acme/widgets'), IN_REPO)
    expect(pr?.number).toBe(77)
  })

  it('normalizes exact linked PR fallback metadata when no GitHub remote is resolved', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(null)
    ghExecFileAsyncMock.mockResolvedValueOnce(
      reply(
        viewPR(77, {
          url: 'https://example.com/pr/77',
          reviewDecision: '',
          autoMergeRequest: { enabledAt: '2026-03-28T00:00:00Z' }
        })
      )
    )

    const pr = await getPRForBranch('/non-github-repo', 'feature/test', 77)

    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(prViewArgs(77), { cwd: '/non-github-repo' })
    expect(pr).toMatchObject({
      number: 77,
      reviewDecision: null,
      autoMergeEnabled: true
    })
    expect(pr?.mergeQueueRequired).toBeUndefined()
  })

  it('falls back to gh pr view when the remote cannot be resolved to GitHub', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(null)
    gitExecFileAsyncMock.mockResolvedValue({ stdout: '', stderr: '' })
    ghExecFileAsyncMock.mockResolvedValueOnce(
      reply(viewPR(7, { url: 'https://example.com/pr/7', isDraft: true, mergeable: 'CONFLICTING' }))
    )

    const pr = await getPRForBranch('/non-github-repo', 'feature/test')

    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(prViewArgs('feature/test'), {
      cwd: '/non-github-repo'
    })
    expect(pr?.number).toBe(7)
    expect(pr?.state).toBe('draft')
    expect(pr?.mergeable).toBe('CONFLICTING')
  })

  it('falls back to REST number lookup when linked PR GraphQL lookup is rate limited', async () => {
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: 'linked-head-oid\n', stderr: '' })
    ghExecFileAsyncMock
      .mockRejectedValueOnce(new Error('GraphQL: API rate limit already exceeded'))
      .mockResolvedValueOnce(
        reply(
          restPull(99, {
            state: 'closed',
            merged_at: '2026-03-28T00:00:00Z',
            mergeable_state: 'clean',
            head: { ref: 'someone/fix', sha: 'linked-head-oid' },
            base: { ref: 'main', sha: 'linked-base-oid' }
          })
        )
      )

    const pr = await getPRForBranch('/repo-root', 'feature/test', 99)

    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(1, prViewArgs(99, 'acme/widgets'), IN_REPO)
    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(2, REST_99, IN_REPO)
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(2)
    expect(pr).toMatchObject({
      number: 99,
      state: 'merged',
      mergeable: 'MERGEABLE',
      headSha: 'linked-head-oid'
    })
  })
})
