import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PRRefreshOutcome } from '../../shared/github/pull-request-refresh-types'
import type { Repo } from '../../shared/repo-types'
import type { GitHubRepoContext, LocalGitExecOptions } from './github-repository-identity'
import { __resetHostedReviewBranchCacheForTests } from '../source-control/hosted-review-branch-cache'

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(),
  exec: vi.fn()
}))
vi.mock('./gh-utils', () => ({
  acquire: vi.fn().mockResolvedValue(undefined),
  release: vi.fn(),
  ghExecFileAsync: mocks.exec,
  classifyPullRequestUpdateError: (message: string) => ({ message }),
  classifyGhError: (message: string) => ({ message }),
  githubRepoContext: (
    repoPath: string,
    connectionId: string | null,
    options: LocalGitExecOptions
  ) => ({ repoPath, connectionId, ...options }),
  ghRepoExecOptions: (context: GitHubRepoContext) => context
}))
vi.mock('./github-api-repository', () => ({
  resolveGitHubRepoExecution: vi.fn().mockResolvedValue({
    ownerRepo: { owner: 'acme', repo: 'widgets' },
    ghOptions: {}
  })
}))
vi.mock('./client/lookup/pr-number-lookup', () => ({
  getRestPRByNumber: vi.fn().mockResolvedValue({ stack: null }),
  getPRByNumber: vi.fn().mockResolvedValue(null)
}))
vi.mock('./client/lookup/branch-lookup-resolution', () => ({
  resolvePRForBranchOutcome: mocks.resolve
}))

import { getPRForBranchOutcome } from './client/lookup/pr-for-branch-outcome'
import { RuntimeGitHubReviewMutationCommands } from '../runtime/runtime-github-review-mutation-commands'

const local: Repo = { id: 'local', path: '/repo', displayName: 'repo', badgeColor: '', addedAt: 0 }
const ssh: Repo = { ...local, id: 'ssh', connectionId: 'ssh-1' }
const otherSsh: Repo = { ...local, id: 'other-ssh', connectionId: 'ssh-2' }
const runtime = new RuntimeGitHubReviewMutationCommands({
  resolveRepo: async (selector) => [local, ssh, otherSsh].find((repo) => repo.id === selector)!,
  getLocalGitArgs: () => [],
  getNotifier: () => null
})

const mutations: { label: string; run: (repo: Repo) => Promise<unknown> }[] = [
  { label: 'merge', run: (repo) => runtime.mergeRepoPR(repo.id, 7) },
  {
    label: 'reopen',
    run: (repo) => runtime.updateRepoPRState(repo.id, 7, { state: 'open' })
  },
  { label: 'ready', run: (repo) => runtime.markRepoPRReadyForReview(repo.id, 7) },
  { label: 'details', run: (repo) => runtime.updateRepoPRDetails(repo.id, 7, { body: 'B' }) },
  { label: 'auto-merge', run: (repo) => runtime.setRepoPRAutoMerge(repo.id, 7, false) },
  { label: 'title', run: (repo) => runtime.updateRepoPRTitle(repo.id, 7, 'T') },
  {
    label: 'requested reviewers',
    run: (repo) => runtime.requestRepoPRReviewers(repo.id, 7, ['octo'])
  },
  {
    label: 'removed reviewers',
    run: (repo) => runtime.removeRepoPRReviewers(repo.id, 7, ['octo'])
  }
]

let finishHeld: (value: PRRefreshOutcome) => void = () => {}
const stale: PRRefreshOutcome = { kind: 'no-pr', fetchedAt: 1 }
const fresh: PRRefreshOutcome = { kind: 'no-pr', fetchedAt: 2 }

function holdLookup(repo: Repo): Promise<PRRefreshOutcome> {
  mocks.resolve.mockImplementationOnce(
    () =>
      new Promise<PRRefreshOutcome>((resolve) => {
        finishHeld = resolve
      })
  )
  return getPRForBranchOutcome(repo.path, 'topic', null, repo.connectionId ?? null)
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetHostedReviewBranchCacheForTests()
  mocks.exec.mockResolvedValue({ stdout: '', stderr: '' })
  mocks.resolve.mockResolvedValue(fresh)
})

describe('PR mutation review-lookup fencing', () => {
  it.each(mutations)('$label starts a fresh lookup after success', async ({ run }) => {
    for (const repo of [local, ssh]) {
      mocks.resolve.mockClear()
      const held = holdLookup(repo)
      await vi.waitFor(() => expect(mocks.resolve).toHaveBeenCalledTimes(1))
      expect([true, { ok: true }]).toContainEqual(await run(repo))
      const after = getPRForBranchOutcome(repo.path, 'topic', null, repo.connectionId ?? null)
      finishHeld(stale)
      expect(await Promise.all([held, after])).toEqual([stale, fresh])
      expect(mocks.resolve).toHaveBeenCalledTimes(2)
    }
  })

  it.each(mutations)('$label keeps sharing the in-flight lookup after failure', async ({ run }) => {
    mocks.exec.mockRejectedValue(new Error('denied'))
    const held = holdLookup(local)
    await vi.waitFor(() => expect(mocks.resolve).toHaveBeenCalledTimes(1))
    await run(local)
    const after = getPRForBranchOutcome(local.path, 'topic', null, null)
    finishHeld(stale)
    expect(await Promise.all([held, after])).toEqual([stale, stale])
    expect(mocks.resolve).toHaveBeenCalledTimes(1)
  })

  it('fences only the host that ran the mutation', async () => {
    const heldLocal = holdLookup(local)
    await vi.waitFor(() => expect(mocks.resolve).toHaveBeenCalledTimes(1))
    const finishLocal = finishHeld
    const heldOther = holdLookup(otherSsh)
    await vi.waitFor(() => expect(mocks.resolve).toHaveBeenCalledTimes(2))
    const finishOther = finishHeld
    await runtime.mergeRepoPR(ssh.id, 7)
    const afterLocal = getPRForBranchOutcome(local.path, 'topic', null, null)
    const afterOther = getPRForBranchOutcome(otherSsh.path, 'topic', null, 'ssh-2')
    finishLocal(stale)
    finishOther(stale)
    expect(await Promise.all([heldLocal, afterLocal, heldOther, afterOther])).toEqual([
      stale,
      stale,
      stale,
      stale
    ])
    expect(mocks.resolve).toHaveBeenCalledTimes(2)
  })
})
