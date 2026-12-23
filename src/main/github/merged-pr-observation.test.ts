import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  GitHubPRRefreshCandidate,
  PRRefreshOutcome
} from '../../shared/github/pull-request-refresh-types'
import type { Repo } from '../../shared/repo-types'
import { RuntimeGitHubReviewMutationCommands } from '../runtime/runtime-github-review-mutation-commands'
import { observeMergedPullRequest } from './merged-pr-observation'
import { addPRRefreshOutcomeObserver } from './pr-refresh-observers'
import { makePR } from './pr-refresh-coordinator-test-harness'

const client = vi.hoisted(() => ({
  mergePR: vi.fn(),
  resolveGitHubApiRepository: vi.fn(),
  getPRForBranchOutcome: vi.fn()
}))
vi.mock('./client', () => client)
vi.mock('./github-api-repository', () => ({
  resolveGitHubApiRepository: client.resolveGitHubApiRepository
}))

const repo: Repo = {
  id: 'repo-1',
  path: '/repo',
  displayName: 'widgets',
  badgeColor: '',
  addedAt: 0
}
const repository = { owner: 'acme', repo: 'widgets', host: 'github.example.com' }
const prUrl = 'https://github.example.com/acme/widgets/pull/12'
const merged = {
  kind: 'found' as const,
  pr: makePR({ state: 'merged', headRefName: 'feature/test', url: prUrl }),
  fetchedAt: 100
}
const tree = {
  id: 'repo-1::/repo/feature',
  repoId: repo.id,
  branch: 'refs/heads/feature/test',
  isBare: false
}

describe('manual merge issue observations', () => {
  let stop: () => void
  let seen: { candidate: GitHubPRRefreshCandidate; outcome: PRRefreshOutcome }[]

  beforeEach(() => {
    vi.resetAllMocks()
    client.mergePR.mockResolvedValue({ ok: true })
    client.resolveGitHubApiRepository.mockResolvedValue(repository)
    client.getPRForBranchOutcome.mockResolvedValue(merged)
    seen = []
    stop = addPRRefreshOutcomeObserver((candidate, outcome) => {
      seen.push({ candidate, outcome })
    })
  })

  afterEach(() => {
    stop()
    vi.restoreAllMocks()
  })

  function commands(owningRepo = repo, worktrees = [tree]) {
    return new RuntimeGitHubReviewMutationCommands({
      resolveRepo: async () => owningRepo,
      getLocalGitArgs: () => [],
      getNotifier: () => null,
      onMerged: (resolved, number, prRepo) =>
        observeMergedPullRequest(resolved, number, prRepo, async () => worktrees)
    })
  }

  it('delivers the fetched merged state to issue subscribers without an open sidebar', async () => {
    await expect(commands().mergeRepoPR(repo.id, 12, 'squash', repository)).resolves.toEqual({
      ok: true
    })

    await vi.waitFor(() => expect(seen).toHaveLength(1))
    expect(seen[0]).toMatchObject({
      candidate: { worktreeId: tree.id, repoId: repo.id, linkedPRNumber: 12, linkedPRUrl: prUrl },
      outcome: merged
    })
    expect(client.getPRForBranchOutcome).toHaveBeenCalledWith('/repo', '', 12, null, null, {
      localGitExecOptions: { admissionTier: 'interactive' },
      linkedPRUrl: prUrl
    })
    expect(client.resolveGitHubApiRepository).toHaveBeenCalledWith('/repo', repository, null, {})
  })

  it('observes every matching workspace but excludes unrelated branches, hosts and repositories', async () => {
    await observeMergedPullRequest(repo, 12, repository, async () => [
      tree,
      { ...tree, id: 'second' },
      { ...tree, id: 'other-branch', branch: 'other' },
      { ...tree, id: 'other-repo', repoId: 'repo-2' },
      { ...tree, id: 'other-host', hostId: 'ssh:remote' },
      { ...tree, id: 'bare', isBare: true },
      {
        ...tree,
        id: 'same-number-other-repository',
        linkedItems: [
          {
            provider: 'github',
            type: 'pr',
            number: 12,
            url: 'https://github.example.com/fork/widgets/pull/12'
          }
        ]
      },
      {
        ...tree,
        id: 'saved-link',
        branch: 'main',
        linkedItems: [{ provider: 'github', type: 'pr', number: 12, url: prUrl }]
      }
    ])

    expect(seen.map(({ candidate }) => candidate.worktreeId)).toEqual([
      tree.id,
      'second',
      'saved-link'
    ])
    expect(client.getPRForBranchOutcome).toHaveBeenCalledTimes(1)
  })

  it('routes a paired client merge through the workspace host and bound GitHub account', async () => {
    const remote: Repo = {
      ...repo,
      connectionId: 'remote',
      executionHostId: 'ssh:remote',
      ghAccount: { host: 'github.example.com', user: 'builder' }
    }
    await observeMergedPullRequest(remote, 12, null, async () => [
      tree,
      { ...tree, id: 'remote-tree', hostId: 'ssh:remote' }
    ])

    expect(client.resolveGitHubApiRepository).toHaveBeenCalledWith('/repo', null, 'remote', {
      ghAccount: remote.ghAccount
    })
    expect(client.getPRForBranchOutcome).toHaveBeenCalledWith('/repo', '', 12, 'remote', null, {
      localGitExecOptions: { ghAccount: remote.ghAccount, admissionTier: 'interactive' },
      linkedPRUrl: prUrl
    })
    expect(seen).toHaveLength(1)
    expect(seen[0]?.candidate).toMatchObject({
      worktreeId: 'remote-tree',
      connectionId: 'remote',
      executionHostId: 'ssh:remote'
    })
  })

  it('resolves the server for a legacy client that sends only owner and repository', async () => {
    const legacy = { owner: repository.owner, repo: repository.repo }

    await observeMergedPullRequest(repo, 12, legacy, async () => [tree])

    expect(client.resolveGitHubApiRepository).toHaveBeenCalledWith('/repo', legacy, null, {})
    expect(seen[0]?.candidate.linkedPRUrl).toBe(prUrl)
  })

  it('does not claim that a queued merge is already merged', async () => {
    const queued = { ...merged, pr: { ...merged.pr, state: 'open' as const } }
    client.getPRForBranchOutcome.mockResolvedValue(queued)

    await observeMergedPullRequest(repo, 12, repository, async () => [tree])

    expect(seen[0]?.outcome).toEqual(queued)
  })

  it('does not observe a refused merge', async () => {
    client.mergePR.mockResolvedValue({ ok: false, error: 'head moved' })

    await expect(commands().mergeRepoPR(repo.id, 12)).resolves.toEqual({
      ok: false,
      error: 'head moved'
    })
    expect(client.getPRForBranchOutcome).not.toHaveBeenCalled()
    expect(seen).toEqual([])
  })

  it('keeps a successful merge successful when the follow-up cannot reach GitHub', async () => {
    const error = new Error('offline')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    client.getPRForBranchOutcome.mockRejectedValue(error)

    await expect(commands().mergeRepoPR(repo.id, 12)).resolves.toEqual({ ok: true })
    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith('[github] post-merge observation failed', error)
    )
    expect(seen).toEqual([])
  })

  it.each<PRRefreshOutcome>([
    { kind: 'no-pr', fetchedAt: 100 },
    { kind: 'upstream-error', errorType: 'network', message: 'offline', fetchedAt: 100 }
  ])('leaves issues alone when the refresh returns $kind', async (outcome) => {
    client.getPRForBranchOutcome.mockResolvedValue(outcome)

    await observeMergedPullRequest(repo, 12, repository, async () => [tree])

    expect(seen).toEqual([])
  })

  it('does not turn folder workspaces into git repositories', async () => {
    await observeMergedPullRequest({ ...repo, kind: 'folder' }, 12, repository, async () => [tree])

    expect(client.getPRForBranchOutcome).not.toHaveBeenCalled()
    expect(seen).toEqual([])
  })
})
