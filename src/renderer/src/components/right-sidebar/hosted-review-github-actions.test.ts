import { beforeEach, expect, it, vi } from 'vitest'
import type { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { Repo } from '../../../../shared/repo-types'
import { updateGitHubHostedReviewTitle } from './hosted-review-github-actions'

const mocks = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/runtime-rpc-client', () => ({
  callRuntimeRpc: mocks.callRuntimeRpc satisfies typeof callRuntimeRpc,
  assertRuntimeEnvironmentCapability: vi.fn()
}))

const repo: Repo = {
  id: 'repo-1',
  path: '/srv/app',
  displayName: 'app',
  badgeColor: '#737373',
  addedAt: 0
}

beforeEach(() => {
  mocks.callRuntimeRpc.mockReset().mockResolvedValue(true)
})

it("edits a paired server's PR title on that server, naming the repo by its id there", async () => {
  await updateGitHubHostedReviewTitle({
    repo: { ...repo, executionHostId: 'runtime:env-1' },
    prNumber: 7,
    title: 'New title'
  })

  expect(mocks.callRuntimeRpc).toHaveBeenCalledWith(
    { kind: 'environment', environmentId: 'env-1' },
    'github.updatePRTitle',
    { repo: 'repo-1', prNumber: 7, title: 'New title', prRepo: null },
    expect.anything()
  )
})

it("edits this machine's PR title here, naming the repo by its checkout", async () => {
  await updateGitHubHostedReviewTitle({ repo, prNumber: 7, title: 'New title' })

  expect(mocks.callRuntimeRpc).toHaveBeenCalledWith(
    { kind: 'local' },
    'github.updatePRTitle',
    { repo: 'path:/srv/app', prNumber: 7, title: 'New title', prRepo: null },
    expect.anything()
  )
})
