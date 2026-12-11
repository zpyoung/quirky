import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { getPRBody as importOriginalPRBody } from '../github/pr-body'
import type { PRRefreshOutcomeObserver } from '../github/pr-refresh-event-publisher'
import type { ObservedPullRequest } from '../issues/pr-issue-linking'
import { IssueStore } from '../issues/issue-store'
import { fixtureCatalog, HUMAN, QUIRKY_TARGET } from '../issues/issues-fixtures'
import { IssuesService } from '../issues/issues-service'
import { PullRequestIssueLinker } from '../issues/pr-issue-linking'

const { mocks, addOutcomeObserver, getPRBody } = await vi.hoisted(async () => {
  const { createGitHubIpcMocks } = await import('./github-ipc-module-mocks')
  return {
    mocks: createGitHubIpcMocks(),
    addOutcomeObserver: vi.fn<(observer: PRRefreshOutcomeObserver) => void>(),
    getPRBody: vi.fn<typeof importOriginalPRBody>()
  }
})

vi.mock('electron', () => mocks.electron)
vi.mock('../github/client', () => mocks.client)
vi.mock('../github/work-item-details', () => mocks.workItemDetails)
vi.mock('../github/pr-refresh-coordinator', () => ({
  ...mocks.prRefresh,
  addPRRefreshOutcomeObserver: addOutcomeObserver
}))
vi.mock('../github/pr-body', () => ({ getPRBody }))
vi.mock('./ui', () => mocks.ui)

import { registerGitHubHandlers } from './github'
import { createGitHubIpcHarness } from './github-ipc-test-harness'

const {
  enqueuePRRefresh: enqueuePRRefreshMock,
  refreshPRNow: refreshPRNowMock,
  reportVisiblePRRefreshCandidates: reportVisiblePRRefreshCandidatesMock
} = mocks.prRefresh

describe('registerGitHubHandlers', () => {
  const harness = createGitHubIpcHarness(mocks)
  const { handlers, store, stats } = harness

  beforeEach(harness.reset)

  it('returns typed automatic PR refresh validation skips without enqueueing', async () => {
    registerGitHubHandlers(store as never, stats as never)
    const candidate = {
      cacheKey: 'missing::feature/test',
      repoPath: '/workspace/missing',
      repoId: 'missing-repo',
      branch: 'feature/test',
      repoKind: 'git' as const
    }

    const first = await handlers['gh:enqueuePRRefresh'](null, {
      candidate,
      reason: 'active',
      priority: 80
    })
    const second = await handlers['gh:enqueuePRRefresh'](null, {
      candidate,
      reason: 'active',
      priority: 80
    })

    expect(first).toEqual({ kind: 'skipped', skippedReason: 'validation-denied' })
    expect(second).toEqual({ kind: 'skipped', skippedReason: 'validation-backoff' })
    expect(first).not.toBe(false)
    expect(second).not.toBe(false)
    expect(enqueuePRRefreshMock).not.toHaveBeenCalled()
  })

  it('uses registered repo routing fields for automatic PR refresh candidates', async () => {
    harness.repos = [
      {
        id: 'repo-ssh',
        path: '/workspace/remote-repo',
        displayName: 'repo',
        badgeColor: '#000',
        addedAt: 0,
        connectionId: 'ssh-real',
        executionHostId: 'ssh:ssh-real'
      }
    ]
    registerGitHubHandlers(store as never, stats as never)

    await handlers['gh:enqueuePRRefresh'](null, {
      candidate: {
        cacheKey: 'remote::feature/test',
        repoPath: '/workspace/remote-repo',
        repoId: 'repo-ssh',
        branch: 'feature/test',
        repoKind: 'git',
        connectionId: 'ssh-stale',
        executionHostId: 'runtime:stale',
        connectionState: 'disconnected',
        localGitOptions: { wslDistro: 'Stale' }
      },
      reason: 'active',
      priority: 80
    })

    const candidate = enqueuePRRefreshMock.mock.calls[0]?.[0]
    expect(candidate).toEqual(
      expect.objectContaining({
        repoPath: '/workspace/remote-repo',
        repoId: 'repo-ssh',
        connectionId: 'ssh-real',
        executionHostId: 'ssh:ssh-real',
        connectionState: 'connected'
      })
    )
    expect(candidate).not.toHaveProperty('localGitOptions')
    // A re-added project gets a new id; queued work keyed by path and host must still run.
    const isRegistered = mocks.prRefresh.setPRRefreshRegistrationCheck.mock.lastCall?.[0]
    expect(isRegistered?.({ ...candidate, repoId: 're-added-repo' })).toBe(true)
  })

  it('reads the PR body on the registered refresh owner when repository ids and paths collide', async () => {
    const db = new IssueStore({ profileDirectory: ':memory:' })
    try {
      const service = new IssuesService({
        db,
        catalog: () => {
          const catalog = fixtureCatalog()
          catalog.worktrees = catalog.worktrees.map((worktree) =>
            worktree.id === QUIRKY_TARGET.workspace
              ? { ...worktree, hostId: 'ssh:owner' }
              : worktree
          )
          return catalog
        }
      })
      const linker = new PullRequestIssueLinker(service)
      const target = QUIRKY_TARGET
      const created = await service.create(
        { target, kind: 'task', title: 'Close on confirmed merge' },
        HUMAN
      )
      if (created.kind !== 'created') {
        throw new Error('Expected a new issue')
      }
      const id = created.issue.id
      const repo = {
        id: 'repo-quirky',
        path: '/work/quirky',
        displayName: 'repo',
        badgeColor: '#000',
        addedAt: 0
      }
      harness.repos = [
        { ...repo, connectionId: 'other', executionHostId: 'ssh:other' },
        { ...repo, connectionId: 'owner', executionHostId: 'ssh:owner' }
      ]
      getPRBody.mockImplementation(async (_path, _number, _repo, connectionId) =>
        connectionId === 'owner' ? `Closes ${id}` : ''
      )
      const observe = vi.fn((observation: ObservedPullRequest) => linker.observe(observation))
      registerGitHubHandlers(store as never, stats as never, { observeIssuePullRequest: observe })
      const onOutcome = addOutcomeObserver.mock.lastCall?.[0]
      if (!onOutcome) {
        throw new Error('Expected Issues to subscribe to the refresh result')
      }
      const head = 'a'.repeat(40)
      const url = 'https://github.com/fixture/fixture/pull/17'
      onOutcome(
        {
          cacheKey: 'fixture',
          repoId: repo.id,
          repoPath: repo.path,
          repoKind: 'git',
          worktreeId: target.workspace,
          branch: 'feature/no-id',
          connectionId: 'owner',
          executionHostId: 'ssh:owner',
          linkedPRUrl: url,
          linkedPRNumber: 17,
          currentHeadOid: head
        },
        {
          kind: 'found',
          fetchedAt: 0,
          pr: {
            number: 17,
            title: 'Linked PR',
            url,
            state: 'merged',
            updatedAt: '2026-12-01T00:00:00Z',
            checksStatus: 'success',
            mergeable: 'MERGEABLE',
            headSha: head,
            prRepo: { owner: 'fixture', repo: 'fixture', host: 'github.com' }
          }
        }
      )
      await observe.mock.results[0]?.value
      expect((await service.get({ id, target })).issue).toMatchObject({
        status: 'done',
        linkedWork: [{ url, state: 'merged', via: 'body' }]
      })
    } finally {
      db.close()
    }
  })

  it('uses the saved GitHub account for a refresh, never the candidate account', async () => {
    const account = { host: 'github.com', user: 'saved' }
    harness.repos = [
      {
        id: 'repo-1',
        path: '/workspace/repo',
        displayName: 'Repo',
        badgeColor: '#000',
        addedAt: 1,
        ghAccount: account
      }
    ]
    registerGitHubHandlers(store as never, stats as never)
    await handlers['gh:enqueuePRRefresh'](null, {
      candidate: {
        cacheKey: '/workspace/repo::topic',
        repoPath: '/workspace/repo',
        repoId: 'repo-1',
        repoKind: 'git',
        branch: 'topic',
        localGitOptions: { ghAccount: { host: 'github.com', user: 'untrusted' } }
      },
      reason: 'active',
      priority: 80
    })
    expect(enqueuePRRefreshMock.mock.lastCall?.[0]).toHaveProperty(
      'localGitOptions.ghAccount',
      account
    )
  })

  it('keeps manual PR refresh validation strict', async () => {
    registerGitHubHandlers(store as never, stats as never)

    await expect(
      handlers['gh:refreshPRNow'](null, {
        candidate: {
          cacheKey: 'missing::feature/test',
          repoPath: '/workspace/missing',
          repoId: 'missing-repo',
          branch: 'feature/test',
          repoKind: 'git'
        }
      })
    ).rejects.toThrow('Access denied: unknown repository path')

    expect(refreshPRNowMock).not.toHaveBeenCalled()
  })

  it('skips stale visible PR refresh candidates without rejecting the batch', async () => {
    registerGitHubHandlers(store as never, stats as never)

    expect(
      handlers['gh:reportVisiblePRRefreshCandidates'](
        { sender: { id: 7, once: vi.fn() } },
        {
          generation: 1,
          candidates: [
            {
              cacheKey: '/workspace/repo::feature/live',
              repoPath: '/workspace/repo',
              branch: 'feature/live',
              repoKind: 'git',
              repoId: 'repo-1'
            },
            {
              cacheKey: '/workspace/missing::feature/stale',
              repoPath: '/workspace/missing',
              branch: 'feature/stale',
              repoKind: 'git',
              repoId: 'repo-missing'
            }
          ]
        }
      )
    ).toBe(true)

    expect(reportVisiblePRRefreshCandidatesMock).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          repoPath: '/workspace/repo',
          repoId: 'repo-1',
          branch: 'feature/live'
        })
      ],
      1,
      7
    )
  })

  it('clears a sender visible PR refresh set when all current candidates are invalid', async () => {
    registerGitHubHandlers(store as never, stats as never)

    await handlers['gh:reportVisiblePRRefreshCandidates'](
      { sender: { id: 8, once: vi.fn() } },
      {
        generation: 2,
        candidates: [
          {
            cacheKey: 'missing::feature/old',
            repoPath: '/workspace/missing',
            repoId: 'missing-repo',
            branch: 'feature/old',
            repoKind: 'git'
          }
        ]
      }
    )

    expect(reportVisiblePRRefreshCandidatesMock).toHaveBeenCalledWith([], 2, 8)
  })
})
