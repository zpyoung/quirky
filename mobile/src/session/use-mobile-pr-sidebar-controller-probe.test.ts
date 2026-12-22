import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountHookAsync } from '../test-support/mounted-react'
import { rpcTestClient } from '../test-support/rpc-test-client'

const fetchGithubRepoSlugMock = vi.fn()

// Only the repo probe matters here; the load path never runs without a branch.
vi.mock('./github-pr-rpc', () => ({
  fetchGithubRepoSlug: (...args: unknown[]) => fetchGithubRepoSlugMock(...args),
  fetchHostedReviewForBranch: vi.fn(),
  fetchPRChecks: vi.fn(),
  fetchPRForBranch: vi.fn(),
  fetchWorkItemDetails: vi.fn()
}))
vi.mock('../source-control/mobile-pr-link', () => ({
  fetchWorktreeLinkedPR: vi.fn(async () => null)
}))

import { useMobilePrSidebarController } from './use-mobile-pr-sidebar-controller'

const client = rpcTestClient([])

async function mountProbe(connState: 'connected' | 'connecting') {
  const hook = await mountHookAsync(useMobilePrSidebarController, {
    client,
    connState,
    worktreeId: 'w',
    branch: null,
    headSha: 'sha'
  })
  // Two ticks: the probe's resolved promise (.then) plus its setState commit.
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
  return hook
}

describe('useMobilePrSidebarController repo probe', () => {
  beforeEach(() => {
    fetchGithubRepoSlugMock
      .mockReset()
      .mockResolvedValue({ ok: true, result: { owner: 'o', repo: 'r' } })
  })

  // A detached HEAD (no branch) must still resolve the probe, or the segment spins forever.
  it('resolves the probe when connected without a branch (detached HEAD)', async () => {
    const hook = await mountProbe('connected')

    expect(fetchGithubRepoSlugMock).toHaveBeenCalledWith(client, 'w')
    expect(hook.current.prSidebarRepoProbeLoaded).toBe(true)
    expect(hook.current.prSidebarIsGithubRepo).toBe(true)
    // No branch means no PR load ran — state stays hidden, never a spinner.
    expect(hook.current.prSidebarState.kind).toBe('hidden')
  })

  it('does not probe until the client is connected', async () => {
    const hook = await mountProbe('connecting')

    expect(fetchGithubRepoSlugMock).not.toHaveBeenCalled()
    expect(hook.current.prSidebarRepoProbeLoaded).toBe(false)
  })
})
