import { beforeEach, describe, expect, it } from 'vitest'
import { githubMocks, reply, viewPR, restPull, ACME, IN_REPO } from './github-client-fixture'

import { getPRForBranchOutcome } from './client/lookup/pr-for-branch-outcome'
import { getPRForBranch } from './client/lookup/get-pr-for-branch'
import { resetPRForBranchMocks } from './client-test-harness'

const {
  ghExecFileAsyncMock,
  getOwnerRepoMock,
  resolvePRRepositoryCandidatesMock,
  gitExecFileAsyncMock,
  rateLimitGuardMock
} = githubMocks

describe('getPRForBranch', () => {
  beforeEach(() => {
    resetPRForBranchMocks(githubMocks)
  })

  /** Primes the branch list and exact view for a merged PR, then the worktree head git reports. */
  function primeMergedBranchPR(
    number: number,
    branch: string,
    headOid: string,
    localHeadOid: string | null,
    overrides: { title?: string; url?: string } = {}
  ): void {
    const { url, ...title } = overrides
    getOwnerRepoMock.mockResolvedValueOnce(ACME)
    ghExecFileAsyncMock
      .mockResolvedValueOnce(
        reply([
          restPull(number, {
            ...title,
            ...(url ? { html_url: url } : {}),
            state: 'closed',
            merged_at: '2026-07-03T21:27:36Z',
            mergeable_state: 'clean',
            head: { ref: branch, sha: headOid }
          })
        ])
      )
      .mockResolvedValueOnce(
        reply(
          viewPR(number, {
            ...overrides,
            state: 'MERGED',
            headRefName: branch,
            headRefOid: headOid
          })
        )
      )
    if (localHeadOid) {
      gitExecFileAsyncMock.mockResolvedValueOnce({ stdout: `${localHeadOid}\n`, stderr: '' })
    }
  }

  it('ignores merged PRs discovered only by branch lookup when the branch moved on', async () => {
    primeMergedBranchPR(
      5511,
      'add-guide-for-mobile-emulator-use',
      'head-oid',
      'new-local-head-oid',
      {
        url: 'https://github.com/stablyai/orca/pull/5511'
      }
    )

    expect(await getPRForBranch('/repo-root', 'add-guide-for-mobile-emulator-use')).toBeNull()
  })

  it('shows a merged branch PR when it still matches the current HEAD', async () => {
    primeMergedBranchPR(5875, 'fix-tab-strip-layout-test', 'current-head-oid', 'current-head-oid', {
      title: 'Merged current branch PR'
    })

    const pr = await getPRForBranch('/repo-root', 'fix-tab-strip-layout-test')

    expect(gitExecFileAsyncMock).toHaveBeenCalledWith(['rev-parse', 'HEAD'], IN_REPO)
    expect(pr).toMatchObject({
      number: 5875,
      title: 'Merged current branch PR',
      state: 'merged',
      headSha: 'current-head-oid'
    })
  })

  const mockMergedBranchPRLookupBehindHead = (): void =>
    primeMergedBranchPR(6011, 'fix-hibernation-wake', 'aaaa1111aaaa1111', 'bbbb2222bbbb2222')

  it('shows a merged branch PR when the worktree head is one of its own commits', async () => {
    mockMergedBranchPRLookupBehindHead()
    ghExecFileAsyncMock.mockResolvedValueOnce(reply([{ number: 6011 }, { number: 42 }]))

    const pr = await getPRForBranch('/repo-root', 'fix-hibernation-wake')

    expect(ghExecFileAsyncMock).toHaveBeenNthCalledWith(
      3,
      ['api', 'repos/acme/widgets/commits/bbbb2222bbbb2222/pulls?per_page=100&page=1'],
      expect.anything()
    )
    expect(pr).toMatchObject({
      number: 6011,
      state: 'merged',
      headSha: 'aaaa1111aaaa1111',
      confirmedContainedHeadOid: 'bbbb2222bbbb2222'
    })
  })

  it('keeps hiding a merged branch PR when the head belongs to a different PR (reused branch)', async () => {
    mockMergedBranchPRLookupBehindHead()
    ghExecFileAsyncMock.mockResolvedValueOnce(reply([{ number: 42 }]))

    const pr = await getPRForBranch('/repo-root', 'fix-hibernation-wake')

    expect(pr).toBeNull()
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(3)

    // A definitive "not part of this PR" answer is immutable for a merged PR:
    // repeated polls must not re-probe GitHub.
    mockMergedBranchPRLookupBehindHead()
    const second = await getPRForBranch('/repo-root', 'fix-hibernation-wake')

    expect(second).toBeNull()
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(5)
  })

  it('keeps hiding a merged branch PR when the commit membership probe fails', async () => {
    mockMergedBranchPRLookupBehindHead()
    ghExecFileAsyncMock.mockRejectedValueOnce(new Error('HTTP 422: No commit found'))

    const pr = await getPRForBranch('/repo-root', 'fix-hibernation-wake')

    expect(pr).toBeNull()
  })

  it('skips the membership probe while the core rate-limit budget is blocked', async () => {
    mockMergedBranchPRLookupBehindHead()
    rateLimitGuardMock.mockImplementation((bucket?: string) =>
      bucket === 'core'
        ? { blocked: true, remaining: 0, limit: 5000, resetAt: 0 }
        : { blocked: false }
    )

    const pr = await getPRForBranch('/repo-root', 'fix-hibernation-wake')

    expect(pr).toBeNull()
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(2)
  })

  it('reuses the cached membership answer instead of re-querying per poll', async () => {
    mockMergedBranchPRLookupBehindHead()
    ghExecFileAsyncMock.mockResolvedValueOnce(reply([{ number: 6011 }]))
    const first = await getPRForBranch('/repo-root', 'fix-hibernation-wake')
    expect(first).toMatchObject({ number: 6011, confirmedContainedHeadOid: 'bbbb2222bbbb2222' })
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(3)

    mockMergedBranchPRLookupBehindHead()
    const second = await getPRForBranch('/repo-root', 'fix-hibernation-wake')

    expect(second).toMatchObject({ number: 6011, confirmedContainedHeadOid: 'bbbb2222bbbb2222' })
    // No fourth membership call: the confirmed answer is immutable and cached.
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(5)
  })

  it('uses the caller-supplied worktree head for the membership probe without shelling out', async () => {
    primeMergedBranchPR(6012, 'fix-hibernation-wake', 'aaaa1111aaaa1111', null)
    ghExecFileAsyncMock.mockResolvedValueOnce(reply([{ number: 6012 }]))

    const outcome = await getPRForBranchOutcome(
      '/repo-root',
      'fix-hibernation-wake',
      null,
      null,
      null,
      {
        currentHeadOid: 'cccc3333cccc3333'
      }
    )

    // Why: the merged-implicit head probe must use the supplied oid — no
    // `rev-parse HEAD` shell-out. (The #9171 guard may still probe the repo
    // default branch for this non-open implicit result; that is unrelated.)
    expect(
      gitExecFileAsyncMock.mock.calls.some(
        (call) => call[0][0] === 'rev-parse' && call[0][1] === 'HEAD'
      )
    ).toBe(false)
    expect(outcome).toMatchObject({
      kind: 'found',
      pr: {
        number: 6012,
        headRefName: 'fix-hibernation-wake',
        confirmedContainedHeadOid: 'cccc3333cccc3333'
      }
    })
  })

  const mergedLinkedPR = viewPR(7447, {
    state: 'MERGED',
    headRefName: 'old-linked-branch',
    headRefOid: 'aaaa1111aaaa1111'
  })

  function mockMergedLinkedPRLookup(): void {
    resolvePRRepositoryCandidatesMock.mockResolvedValueOnce({ candidates: [ACME], headRepo: ACME })
    ghExecFileAsyncMock.mockResolvedValueOnce(reply(mergedLinkedPR))
  }

  const linkedOutcome = (options?: { currentHeadOid: string }) =>
    getPRForBranchOutcome('/repo-root', 'new-work', 7447, null, null, options)
  const AT_HEAD = { currentHeadOid: 'bbbb2222bbbb2222' }
  const divergedFromMergedPR = {
    kind: 'found',
    pr: { number: 7447, state: 'merged', headDivergedFromMergedPRAtOid: 'bbbb2222bbbb2222' }
  }
  const fullPage = Array.from({ length: 100 }, (_, index) => ({ number: 1000 + index }))

  it('stamps confirmedContainedHeadOid for a linked merged PR when HEAD is its commit', async () => {
    mockMergedLinkedPRLookup()
    ghExecFileAsyncMock.mockResolvedValueOnce(reply([{ number: 7447 }]))

    const outcome = await linkedOutcome(AT_HEAD)

    expect(outcome).toMatchObject({
      kind: 'found',
      pr: { number: 7447, state: 'merged', confirmedContainedHeadOid: 'bbbb2222bbbb2222' }
    })
    expect(outcome.kind === 'found' ? outcome.pr.headDivergedFromMergedPRAtOid : undefined).toBe(
      undefined
    )
  })

  it('stamps headDivergedFromMergedPRAtOid for a linked merged PR with a definite miss', async () => {
    mockMergedLinkedPRLookup()
    ghExecFileAsyncMock.mockResolvedValueOnce(reply([{ number: 42 }]))

    expect(await linkedOutcome(AT_HEAD)).toMatchObject(divergedFromMergedPR)
  })

  it('stamps linked merged divergence when a later membership page proves absence', async () => {
    mockMergedLinkedPRLookup()
    // Page 1 is full and omits the linked PR (truncated), but page 2 is short and
    // still omits it — that pair definitively proves the head is not contained.
    ghExecFileAsyncMock
      .mockResolvedValueOnce(reply(fullPage))
      .mockResolvedValueOnce(reply([{ number: 2000 }]))

    expect(await linkedOutcome(AT_HEAD)).toMatchObject(divergedFromMergedPR)
  })

  it('stamps linked merged divergence via the PR url when no repo candidates resolve', async () => {
    // Fallback path: no resolved candidates, so `gh pr view` returns the PR with
    // dataRepo=null. The membership probe must still run against the repo derived
    // from the PR's own URL so a diverged merged linked PR can clear.
    resolvePRRepositoryCandidatesMock.mockResolvedValueOnce({ candidates: [], headRepo: null })
    ghExecFileAsyncMock
      .mockResolvedValueOnce(reply(mergedLinkedPR))
      .mockResolvedValueOnce(reply([{ number: 2000 }]))

    expect(await linkedOutcome(AT_HEAD)).toMatchObject(divergedFromMergedPR)
    expect(ghExecFileAsyncMock).toHaveBeenCalledWith(
      ['api', 'repos/acme/widgets/commits/bbbb2222bbbb2222/pulls?per_page=100&page=1'],
      expect.anything()
    )
  })

  const blockCoreBudget = (): void => {
    rateLimitGuardMock.mockImplementation((bucket?: string) =>
      bucket === 'core'
        ? { blocked: true, remaining: 0, limit: 5000, resetAt: 0 }
        : { blocked: false }
    )
  }

  it.each([
    {
      when: 'membership pages stay full to the cap',
      // Every page up to the cap is full and omits the linked PR, so absence can
      // never be proven — the probe must stay unknown rather than clear the link.
      prime: () => {
        for (let page = 0; page < 5; page += 1) {
          ghExecFileAsyncMock.mockResolvedValueOnce(reply(fullPage))
        }
      },
      options: AT_HEAD,
      ghCalls: 7
    },
    {
      when: 'the membership probe is rate-limited',
      prime: blockCoreBudget,
      options: AT_HEAD,
      ghCalls: 2
    },
    {
      when: 'the membership probe throws',
      prime: () => {
        ghExecFileAsyncMock.mockRejectedValueOnce(new Error('HTTP 422: No commit found'))
      },
      options: AT_HEAD,
      ghCalls: 3
    },
    {
      when: 'the membership probe returns a non-array payload',
      prime: () => {
        ghExecFileAsyncMock.mockResolvedValueOnce(reply({ message: 'Server Error' }))
      },
      options: AT_HEAD,
      ghCalls: 3
    },
    { when: 'there is no current head oid', prime: () => {}, options: undefined, ghCalls: 2 }
  ])('leaves linked merged divergence unset when $when', async ({ prime, options, ghCalls }) => {
    mockMergedLinkedPRLookup()
    prime()

    const outcome = await linkedOutcome(options)

    expect(outcome).toMatchObject({ kind: 'found', pr: { number: 7447, state: 'merged' } })
    expect(outcome.kind === 'found' ? outcome.pr.headDivergedFromMergedPRAtOid : undefined).toBe(
      undefined
    )
    expect(ghExecFileAsyncMock).toHaveBeenCalledTimes(ghCalls)
  })
})
