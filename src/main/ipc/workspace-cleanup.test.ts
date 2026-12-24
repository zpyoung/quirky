import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ipcMain } from 'electron'
import type { Store } from '../persistence'
import type { DiffComment } from '../../shared/diff-comment-types'
import type { GitStatusResult } from '../../shared/git-status-types'
import type { Repo } from '../../shared/repo-types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { GitWorktreeInfo } from '../../shared/worktree/types'
import type { WorkspaceCleanupScanProgress } from '../../shared/workspace-cleanup'
import type { PRInfo } from '../../shared/github/pull-request-types'
import { getGitHubPRCacheKeyCandidates } from '../../shared/github/github-cache-key'
import { evaluateWorkspaceCleanup } from '../../shared/workspace-cleanup-evaluation'
import {
  getDefaultWorkspaceCleanupRules,
  resolveWorkspaceCleanupPolicy
} from '../../shared/workspace-cleanup-policy'
import { canQueueWorkspaceCleanupCandidate } from '../../shared/workspace-cleanup'

const {
  lstatMock,
  readFileMock,
  listRepoWorktreesMock,
  getStatusMock,
  gitExecFileAsyncMock,
  listRegisteredPtysMock,
  getWorkItemByOwnerRepoMock
} = vi.hoisted(() => ({
  lstatMock: vi.fn(),
  readFileMock: vi.fn(),
  listRepoWorktreesMock: vi.fn(),
  getStatusMock: vi.fn(),
  gitExecFileAsyncMock: vi.fn(),
  listRegisteredPtysMock: vi.fn(),
  getWorkItemByOwnerRepoMock: vi.fn()
}))

vi.mock('../github/client/fetch/get-work-item', () => ({
  getWorkItemByOwnerRepo: getWorkItemByOwnerRepoMock
}))

vi.mock('../worktree-at-risk-local-files', () => ({
  // the at-risk read spawns real git; these tests cover status, upstream and merge evidence
  readWorktreeAtRiskLocalFiles: vi.fn(async () => ({ count: 0, samplePaths: [], complete: true }))
}))

vi.mock('node:fs/promises', () => ({
  lstat: lstatMock,
  readFile: readFileMock
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn(),
    removeHandler: vi.fn()
  }
}))

vi.mock('../repo-worktrees', () => ({
  listRepoWorktrees: listRepoWorktreesMock,
  createFolderWorktree: vi.fn()
}))

vi.mock('../git/status', () => ({
  getStatus: getStatusMock
}))

vi.mock('../git/runner', () => ({
  gitExecFileAsync: gitExecFileAsyncMock
}))

vi.mock('../memory/pty-registry', () => ({
  listRegisteredPtys: listRegisteredPtysMock
}))

// Why: snapshot persistence does real file I/O; covered in workspace-cleanup-snapshot-ipc.test.ts.
vi.mock('../workspace-cleanup-scan-snapshot', () => ({
  persistWorkspaceCleanupScanResult: vi.fn(async () => undefined),
  readWorkspaceCleanupScanSnapshot: vi.fn(async () => null)
}))

import { scanWorkspaceCleanup } from './workspace-cleanup'

const NOW = 1_700_000_000_000
const REPO: Repo = {
  id: 'repo-1',
  path: '/repo',
  displayName: 'Repo',
  badgeColor: '#000',
  addedAt: NOW,
  symlinkPaths: ['node_modules']
}
const LARGE_WORKTREE_COUNT = 150_000

function buildGitWorktrees(count: number): GitWorktreeInfo[] {
  const worktrees: GitWorktreeInfo[] = []
  for (let index = 0; index < count; index += 1) {
    worktrees.push({
      path: `/repo-feature-${index}`,
      head: `abc${index}`,
      branch: `refs/heads/feature-${index}`,
      isBare: false,
      isMainWorktree: false
    })
  }
  return worktrees
}

function buildWorktreeIds(repoId: string, count: number): string[] {
  const worktreeIds: string[] = []
  for (let index = 0; index < count; index += 1) {
    worktreeIds.push(`${repoId}::/repo-feature-${index}`)
  }
  return worktreeIds
}

function makeWorktreeMeta(overrides: Partial<WorktreeMeta> = {}): WorktreeMeta {
  return {
    displayName: 'Feature',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: NOW,
    ...overrides
  }
}

function makeStore(
  options: {
    baseRef?: string
    diffComments?: DiffComment[]
    lastActivityAt?: number
    linkedIssue?: number | null
    repos?: Repo[]
    pr?: PRInfo
    branch?: string
  } = {}
): Store {
  const baseRef = Object.hasOwn(options, 'baseRef') ? options.baseRef : 'origin/main'
  return {
    getRepos: () => options.repos ?? [REPO],
    getWorktreeMeta: () => ({
      linkedPR: null,
      linkedIssue: options.linkedIssue ?? null,
      lastActivityAt: options.lastActivityAt ?? NOW - 40 * 24 * 60 * 60 * 1000,
      baseRef,
      diffComments: options.diffComments
    }),
    getAllWorktreeMeta: () => ({}),
    getGitHubCache: () => ({
      pr: options.pr
        ? {
            [getGitHubPRCacheKeyCandidates(REPO, options.branch ?? 'feature')[0]]: {
              data: options.pr
            }
          }
        : {},
      issue: {}
    })
  } as unknown as Store
}

describe('workspace cleanup scan', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    lstatMock.mockReset()
    readFileMock.mockReset()
    listRepoWorktreesMock.mockReset()
    getStatusMock.mockReset()
    gitExecFileAsyncMock.mockReset()
    listRegisteredPtysMock.mockReset()
    getWorkItemByOwnerRepoMock.mockReset()
    listRegisteredPtysMock.mockReturnValue([])
    lstatMock.mockResolvedValue({ mtimeMs: 0 })
    readFileMock.mockRejectedValue(new Error('not a gitdir pointer'))
    vi.mocked(ipcMain.handle).mockReset()
    vi.mocked(ipcMain.removeHandler).mockReset()
    listRepoWorktreesMock.mockResolvedValue([
      {
        path: '/repo-feature',
        head: 'abc123',
        branch: 'refs/heads/feature',
        isBare: false,
        isMainWorktree: false
      }
    ])
    getStatusMock.mockResolvedValue({
      entries: [],
      conflictOperation: 'unknown',
      upstreamStatus: { hasUpstream: true, ahead: 0, behind: 0 }
    } satisfies GitStatusResult)
    gitExecFileAsyncMock.mockResolvedValue({ stdout: '0\n', stderr: '' })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('default-selects inactive workspaces when git status is clean', async () => {
    const result = await scanWorkspaceCleanup(makeStore())

    expect(getStatusMock).toHaveBeenCalledWith('/repo-feature', {
      includeLineStats: false,
      signal: expect.any(AbortSignal),
      sharedLinkPaths: ['node_modules']
    })
    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0]).toMatchObject({
      tier: 'ready',
      selectedByDefault: true,
      reasons: expect.arrayContaining(['idle-clean']),
      git: {
        clean: true,
        upstreamAhead: 0
      }
    })
  })

  it.each<[string, number, string]>([
    ['workday-pando', 36, 'fix-remove-bugs'],
    ['workday-pando', 9, 'feat-cleanup-preview'],
    ['workday-pando', 37, 'wrk4-19-show-how-much-disk-space'],
    ['workday-pando', 13, 'wrk4-2-sort-pando-list-by-last'],
    ['workday-pando', 23, 'wrk4-7-say-how-much-space-pando'],
    ['workday-pando', 24, 'wrk4-8-let-me-leave-a-note'],
    ['workday-digest-web', 34, 'waiting-days']
  ])(
    'rechecks stale "Its pull request is still open" for %s #%s %s',
    async (project, number, branch) => {
      listRepoWorktreesMock.mockResolvedValue([
        {
          path: `/${project}/${branch}`,
          head: 'abc123',
          branch: `refs/heads/${branch}`,
          isBare: false,
          isMainWorktree: false
        }
      ])
      const pr: PRInfo = {
        number,
        title: branch,
        state: 'open',
        url: `https://github.com/zpyoung/${project}/pull/${number}`,
        checksStatus: 'success',
        mergeable: 'UNKNOWN',
        updatedAt: '2023-10-01T00:00:00Z'
      }
      const freshHead = 'a'.repeat(40)
      gitExecFileAsyncMock.mockImplementation(async (argv: string[]) => ({
        stdout: argv.includes('HEAD^{commit}') ? freshHead : '0\n',
        stderr: ''
      }))
      getWorkItemByOwnerRepoMock.mockResolvedValue({
        type: 'pr',
        number,
        state: 'merged',
        headSha: freshHead
      })
      const result = await scanWorkspaceCleanup(makeStore({ pr, branch }))
      const candidate = result.candidates[0]
      expect(candidate.blockers).not.toContain('open-pr')
      expect(candidate.blockers).not.toContain('pr-state-unknown')
      expect(candidate.reasons).toContain('merged')
      expect(candidate.git.merge?.mergedReview).toEqual({
        number,
        provider: 'github',
        containsHead: true
      })
      expect(pr.state).toBe('open')
      expect(getWorkItemByOwnerRepoMock).toHaveBeenCalledWith(
        REPO.path,
        { owner: 'zpyoung', repo: project, host: 'github.com' },
        number,
        'pr',
        null,
        { admissionTier: 'background' },
        expect.any(AbortSignal)
      )
    }
  )

  it.each(['open', 'draft', 'closed', 'merged'] as const)(
    'uses a fresh %s state even when the cached open state is recent',
    async (state) => {
      const pr: PRInfo = {
        number: 36,
        title: 'fix-remove-bugs',
        state: 'open',
        url: 'https://github.com/zpyoung/workday-pando/pull/36',
        checksStatus: 'success',
        mergeable: 'UNKNOWN',
        updatedAt: new Date(NOW).toISOString()
      }
      getWorkItemByOwnerRepoMock.mockResolvedValue({ type: 'pr', number: 36, state })
      const result = await scanWorkspaceCleanup(makeStore({ pr }))
      expect(result.candidates[0].blockers.includes('open-pr')).toBe(
        state === 'open' || state === 'draft'
      )
      expect(result.candidates[0].blockers).not.toContain('pr-state-unknown')
    }
  )

  it.each(['unavailable', 'error', 'timeout'])(
    'keeps a worktree when its pull request state cannot be checked: %s',
    async (failure) => {
      const pr: PRInfo = {
        number: 36,
        title: 'fix-remove-bugs',
        state: 'draft',
        url: 'https://github.com/zpyoung/workday-pando/pull/36',
        checksStatus: 'success',
        mergeable: 'UNKNOWN',
        updatedAt: '2023-10-01T00:00:00Z'
      }
      if (failure === 'error') {
        getWorkItemByOwnerRepoMock.mockRejectedValue(new Error('GitHub unreachable'))
      } else if (failure === 'timeout') {
        getWorkItemByOwnerRepoMock.mockImplementation(
          (_path, _repository, _number, _type, _connection, _options, signal: AbortSignal) =>
            new Promise((_, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason), { once: true })
            })
        )
      } else {
        getWorkItemByOwnerRepoMock.mockResolvedValue(null)
      }
      const scanning = scanWorkspaceCleanup(makeStore({ pr }))
      if (failure === 'timeout') {
        await vi.advanceTimersByTimeAsync(8_001)
      }
      const result = await scanning
      const candidate = result.candidates[0]
      if (failure === 'timeout') {
        expect(getWorkItemByOwnerRepoMock.mock.calls[0][6].aborted).toBe(true)
      }
      expect(candidate.blockers).toContain('pr-state-unknown')
      expect(candidate.blockers).not.toContain('open-pr')
      expect(canQueueWorkspaceCleanupCandidate(candidate)).toBe(true)
      expect(candidate.tier).not.toBe('protected')
      expect(
        evaluateWorkspaceCleanup(
          candidate,
          resolveWorkspaceCleanupPolicy(
            {
              workspaceCleanupPolicy: {
                ...getDefaultWorkspaceCleanupRules(),
                unchanged: { enabled: true, afterDays: 1 }
              }
            },
            null
          ),
          NOW
        )
      ).toMatchObject({
        action: 'keep',
        cause: 'pr-state-unknown'
      })
    }
  )

  it('reports cleanup scan progress as inactive workspaces are checked', async () => {
    listRepoWorktreesMock.mockResolvedValue([
      {
        path: '/repo-feature-a',
        head: 'abc123',
        branch: 'refs/heads/feature-a',
        isBare: false,
        isMainWorktree: false
      },
      {
        path: '/repo-feature-b',
        head: 'def456',
        branch: 'refs/heads/feature-b',
        isBare: false,
        isMainWorktree: false
      }
    ])
    const progress: unknown[] = []

    const result = await scanWorkspaceCleanup(
      makeStore(),
      { scanId: 'scan-1' },
      { onProgress: (event) => progress.push(event) }
    )

    expect(result.candidates).toHaveLength(2)
    expect(progress[0]).toMatchObject({
      scanId: 'scan-1',
      scannedWorktreeCount: 0,
      totalWorktreeCount: 1,
      candidates: []
    })
    const candidateProgress = progress.filter(
      (event): event is WorkspaceCleanupScanProgress =>
        (event as WorkspaceCleanupScanProgress).candidateMode === 'append' &&
        (event as WorkspaceCleanupScanProgress).candidates.length > 0
    )
    expect(candidateProgress.length).toBeLessThanOrEqual(2)
    const progressWorktreeIds = candidateProgress.flatMap((event) =>
      event.candidates.map((candidate) => candidate.worktreeId)
    )
    expect(progressWorktreeIds).toHaveLength(2)
    expect(progressWorktreeIds).toEqual(
      expect.arrayContaining(['repo-1::/repo-feature-a', 'repo-1::/repo-feature-b'])
    )
    expect(progress.at(-1)).toMatchObject({
      scanId: 'scan-1',
      scannedWorktreeCount: 2,
      totalWorktreeCount: 2
    })
  })

  it('emits ready rows while another activity metadata read is stalled', async () => {
    listRepoWorktreesMock.mockResolvedValue([
      {
        path: '/repo-feature-a',
        head: 'abc123',
        branch: 'refs/heads/feature-a',
        isBare: false,
        isMainWorktree: false
      },
      {
        path: '/repo-feature-b',
        head: 'def456',
        branch: 'refs/heads/feature-b',
        isBare: false,
        isMainWorktree: false
      }
    ])
    lstatMock.mockImplementation((targetPath: string) => {
      if (targetPath.startsWith('/repo-feature-a')) {
        return new Promise(() => undefined)
      }
      return Promise.resolve({ mtimeMs: 0 })
    })
    const progress: WorkspaceCleanupScanProgress[] = []

    const scanPromise = scanWorkspaceCleanup(
      makeStore(),
      { scanId: 'scan-1' },
      { onProgress: (event) => progress.push(event) }
    )

    await vi.waitFor(() => {
      expect(
        progress.some((event) => event.candidates[0]?.worktreeId === 'repo-1::/repo-feature-b')
      ).toBe(true)
    })
    expect(progress.at(-1)).toMatchObject({
      scannedWorktreeCount: 1,
      totalWorktreeCount: 1
    })

    await vi.advanceTimersByTimeAsync(8_000)
    const result = await scanPromise

    expect(result.candidates.map((candidate) => candidate.worktreeId)).toEqual(
      expect.arrayContaining(['repo-1::/repo-feature-a', 'repo-1::/repo-feature-b'])
    )
  })

  it('keeps raw scan errors out of renderer-facing results', async () => {
    listRepoWorktreesMock.mockRejectedValue(new Error('fatal: path /Users/alice/private failed'))

    const result = await scanWorkspaceCleanup(makeStore())

    expect(result.errors).toEqual([
      {
        repoId: 'repo-1',
        repoName: 'Repo',
        executionHostId: 'local',
        message: 'Git could not list worktrees.'
      }
    ])
  })

  it('aborts a hung worktree list when the cleanup timeout fires', async () => {
    let signal: AbortSignal | undefined
    listRepoWorktreesMock.mockImplementation((_repo: Repo, options?: { signal?: AbortSignal }) => {
      signal = options?.signal
      return new Promise<GitWorktreeInfo[]>(() => {})
    })

    const scan = scanWorkspaceCleanup(makeStore())
    await vi.advanceTimersByTimeAsync(8_000)

    await expect(scan).resolves.toEqual({
      scannedAt: NOW,
      candidates: [],
      errors: [
        {
          repoId: 'repo-1',
          repoName: 'Repo',
          executionHostId: 'local',
          message: 'Timed out listing worktrees.'
        }
      ]
    })
    expect(signal?.aborted).toBe(true)
  })

  it('skips disconnected remote workspaces without a scan warning', async () => {
    const result = await scanWorkspaceCleanup(
      makeStore({
        repos: [{ ...REPO, connectionId: 'ssh-1' }]
      })
    )

    expect(result.errors).toEqual([])
    expect(result.candidates).toEqual([])
  })

  it('uses direct metadata lookup for focused disconnected remote preflight', async () => {
    const targetWorktreeId = 'repo-1::/remote/repo-feature'
    const targetMeta = makeWorktreeMeta({
      displayName: 'Remote Feature',
      lastActivityAt: NOW - 2 * 24 * 60 * 60 * 1000
    })
    const getWorktreeMeta = vi.fn((worktreeId: string) =>
      worktreeId === targetWorktreeId ? targetMeta : undefined
    )
    const getAllWorktreeMeta = vi.fn(() => {
      throw new Error('focused disconnected SSH preflight should not enumerate all metadata')
    })
    const store = {
      getRepos: () => [{ ...REPO, connectionId: 'ssh-1' }],
      getWorktreeMeta,
      getAllWorktreeMeta,
      getGitHubCache: () => ({ pr: {}, issue: {} })
    } as unknown as Store

    const result = await scanWorkspaceCleanup(store, { worktreeId: targetWorktreeId })

    expect(getWorktreeMeta).toHaveBeenCalledWith(targetWorktreeId)
    expect(getAllWorktreeMeta).not.toHaveBeenCalled()
    expect(result.errors).toEqual([])
    expect(result.candidates[0]).toMatchObject({
      worktreeId: targetWorktreeId,
      path: '/remote/repo-feature',
      blockers: ['ssh-disconnected'],
      git: {
        clean: null,
        checkedAt: null
      }
    })
  })

  it('stats only the requested worktree during focused local preflight scans', async () => {
    listRepoWorktreesMock.mockResolvedValue([
      {
        path: '/repo-feature-a',
        head: 'abc123',
        branch: 'refs/heads/feature-a',
        isBare: false,
        isMainWorktree: false
      },
      {
        path: '/repo-feature-b',
        head: 'def456',
        branch: 'refs/heads/feature-b',
        isBare: false,
        isMainWorktree: false
      }
    ])

    const result = await scanWorkspaceCleanup(makeStore(), {
      worktreeId: 'repo-1::/repo-feature-b'
    })

    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0]?.worktreeId).toBe('repo-1::/repo-feature-b')
    expect(lstatMock).toHaveBeenCalledTimes(2)
    expect(lstatMock).toHaveBeenCalledWith('/repo-feature-b')
    expect(lstatMock).toHaveBeenCalledWith(path.join('/repo-feature-b', '.git'))
  })

  it('filters out recent workspaces before running git status', async () => {
    const result = await scanWorkspaceCleanup(
      makeStore({
        lastActivityAt: NOW - 2 * 24 * 60 * 60 * 1000
      })
    )

    expect(getStatusMock).not.toHaveBeenCalled()
    expect(gitExecFileAsyncMock).not.toHaveBeenCalled()
    expect(result.candidates).toEqual([])
  })

  it('stats only broad-scan rows that remain possible cleanup candidates', async () => {
    listRepoWorktreesMock.mockResolvedValue([
      {
        path: '/repo',
        head: 'main123',
        branch: 'refs/heads/main',
        isBare: false,
        isMainWorktree: true
      },
      {
        path: '/repo-old',
        head: 'old123',
        branch: 'refs/heads/old',
        isBare: false,
        isMainWorktree: false
      },
      {
        path: '/repo-recent',
        head: 'recent123',
        branch: 'refs/heads/recent',
        isBare: false,
        isMainWorktree: false
      },
      {
        path: '/repo-new-created',
        head: 'created123',
        branch: 'refs/heads/created',
        isBare: false,
        isMainWorktree: false
      }
    ])
    const metadataByWorktreeId: Record<string, WorktreeMeta> = {
      'repo-1::/repo-old': makeWorktreeMeta({
        lastActivityAt: NOW - 40 * 24 * 60 * 60 * 1000,
        baseRef: 'origin/main'
      }),
      'repo-1::/repo-recent': makeWorktreeMeta({
        lastActivityAt: NOW - 2 * 24 * 60 * 60 * 1000,
        baseRef: 'origin/main'
      }),
      'repo-1::/repo-new-created': makeWorktreeMeta({
        createdAt: NOW - 1_000,
        lastActivityAt: NOW - 40 * 24 * 60 * 60 * 1000,
        baseRef: 'origin/main'
      })
    }
    const store = {
      ...makeStore(),
      getWorktreeMeta: (worktreeId: string) => metadataByWorktreeId[worktreeId]
    } as unknown as Store

    const result = await scanWorkspaceCleanup(store)

    expect(result.candidates.map((candidate) => candidate.worktreeId)).toEqual([
      'repo-1::/repo-old'
    ])
    expect(lstatMock).toHaveBeenCalledTimes(2)
    expect(lstatMock).toHaveBeenCalledWith('/repo-old')
    expect(lstatMock).toHaveBeenCalledWith(path.join('/repo-old', '.git'))
    expect(getStatusMock).toHaveBeenCalledTimes(1)
  })

  it('falls back when broad-scan activity metadata stalls', async () => {
    lstatMock.mockReturnValue(new Promise(() => undefined))
    const progress: unknown[] = []

    const scanPromise = scanWorkspaceCleanup(
      makeStore(),
      { scanId: 'scan-1' },
      { onProgress: (event) => progress.push(event) }
    )
    await vi.advanceTimersByTimeAsync(8_000)

    const result = await scanPromise

    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0]?.worktreeId).toBe('repo-1::/repo-feature')
    expect(progress[0]).toMatchObject({
      scanId: 'scan-1',
      scannedWorktreeCount: 0,
      totalWorktreeCount: 1
    })
    expect(progress.at(-1)).toMatchObject({
      scanId: 'scan-1',
      scannedWorktreeCount: 1,
      totalWorktreeCount: 1
    })
  })

  it('stops statting a repo after the first activity metadata timeout', async () => {
    listRepoWorktreesMock.mockResolvedValue(
      ['/repo-a', '/repo-b', '/repo-c', '/repo-d'].map((worktreePath, index) => ({
        path: worktreePath,
        head: `head-${index}`,
        branch: `refs/heads/branch-${index}`,
        isBare: false,
        isMainWorktree: false
      }))
    )
    lstatMock.mockReturnValue(new Promise(() => undefined))

    const scanPromise = scanWorkspaceCleanup(makeStore())
    await vi.advanceTimersByTimeAsync(8_000)
    const result = await scanPromise

    expect(result.candidates).toHaveLength(4)
    expect(lstatMock).not.toHaveBeenCalledWith('/repo-d')
    expect(lstatMock).not.toHaveBeenCalledWith(path.join('/repo-d', '.git'))
  })

  it('includes focused remove preflight rows even when they are recent', async () => {
    const result = await scanWorkspaceCleanup(
      makeStore({
        lastActivityAt: NOW - 2 * 24 * 60 * 60 * 1000
      }),
      { worktreeId: 'repo-1::/repo-feature' }
    )

    expect(getStatusMock).toHaveBeenCalledTimes(1)
    expect(result.candidates[0]).toMatchObject({
      worktreeId: 'repo-1::/repo-feature',
      git: {
        clean: true,
        checkedAt: expect.any(Number)
      }
    })
  })

  it('only inspects the target repo during focused scans', async () => {
    const repoTwo = { ...REPO, id: 'repo-2', path: '/repo-two', displayName: 'Repo Two' }
    listRepoWorktreesMock.mockImplementation((repo: Repo) =>
      Promise.resolve([
        {
          path: `${repo.path}-feature`,
          head: 'abc123',
          branch: 'refs/heads/feature',
          isBare: false,
          isMainWorktree: false
        }
      ])
    )

    const result = await scanWorkspaceCleanup(
      makeStore({
        repos: [REPO, repoTwo]
      }),
      { worktreeId: 'repo-2::/repo-two-feature' }
    )

    expect(listRepoWorktreesMock).toHaveBeenCalledTimes(1)
    expect(listRepoWorktreesMock).toHaveBeenCalledWith(repoTwo, {
      signal: expect.any(AbortSignal)
    })
    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0]).toMatchObject({
      worktreeId: 'repo-2::/repo-two-feature',
      repoId: 'repo-2'
    })
  })

  it('returns no focused scan rows when the encoded repo id is unknown', async () => {
    const result = await scanWorkspaceCleanup(makeStore(), {
      worktreeId: 'missing-repo::/repo-feature'
    })

    expect(listRepoWorktreesMock).not.toHaveBeenCalled()
    expect(getStatusMock).not.toHaveBeenCalled()
    expect(result).toEqual({
      scannedAt: NOW,
      candidates: [],
      errors: []
    })
  })

  it('honors renderer git deferrals without hiding the workspace', async () => {
    const result = await scanWorkspaceCleanup(makeStore(), {
      skipGitWorktreeIds: ['repo-1::/repo-feature']
    })

    expect(getStatusMock).not.toHaveBeenCalled()
    expect(result.candidates[0]).toMatchObject({
      tier: 'review',
      selectedByDefault: false,
      reasons: ['idle-clean'],
      git: {
        clean: null,
        checkedAt: null
      }
    })
  })

  it('uses remote commit presence when a clean inactive workspace has no upstream', async () => {
    getStatusMock.mockResolvedValue({
      entries: [],
      conflictOperation: 'unknown',
      upstreamStatus: { hasUpstream: false, ahead: 0, behind: 0 }
    } satisfies GitStatusResult)
    gitExecFileAsyncMock.mockImplementation(async (args: string[]) => ({
      stdout: args.includes('--remotes') ? '0\n' : '',
      stderr: ''
    }))

    const result = await scanWorkspaceCleanup(makeStore())

    expect(getStatusMock).toHaveBeenCalledTimes(1)
    expect(gitExecFileAsyncMock).toHaveBeenCalledWith(
      ['rev-list', '--count', 'HEAD', '--not', '--remotes'],
      expect.objectContaining({ cwd: '/repo-feature', signal: expect.any(AbortSignal) })
    )
    expect(result.candidates[0]).toMatchObject({
      tier: 'ready',
      selectedByDefault: true,
      git: {
        clean: true,
        upstreamAhead: null
      }
    })
  })

  it('protects clean inactive workspaces with local-only commits', async () => {
    getStatusMock.mockResolvedValue({
      entries: [],
      conflictOperation: 'unknown',
      upstreamStatus: { hasUpstream: false, ahead: 0, behind: 0 }
    } satisfies GitStatusResult)
    gitExecFileAsyncMock.mockImplementation(async (args: string[]) => ({
      stdout: args.includes('--remotes') ? '2\n' : '',
      stderr: ''
    }))

    const result = await scanWorkspaceCleanup(makeStore())

    expect(result.candidates[0]).toMatchObject({
      tier: 'protected',
      selectedByDefault: false,
      blockers: ['unpushed-commits'],
      git: {
        clean: true,
        upstreamAhead: null
      }
    })
  })

  it('keeps diff notes as context instead of blocking inactive cleanup', async () => {
    const result = await scanWorkspaceCleanup(
      makeStore({
        baseRef: undefined,
        diffComments: [
          {
            id: 'comment-1',
            worktreeId: 'repo-1::/repo-feature',
            filePath: 'src/file.ts',
            lineNumber: 12,
            body: 'Follow up before deleting',
            createdAt: NOW - 1_000,
            side: 'modified'
          }
        ]
      })
    )

    expect(result.candidates[0]).toMatchObject({
      tier: 'ready',
      selectedByDefault: true,
      reasons: ['idle-clean'],
      localContext: {
        diffCommentCount: 1,
        newestDiffCommentAt: NOW - 1_000
      }
    })
  })

  it('summarizes large diff-note lists without hitting argument limits', async () => {
    const diffComments = Array.from({ length: 150_000 }, (_, index): DiffComment => ({
      id: `comment-${index}`,
      worktreeId: 'repo-1::/repo-feature',
      filePath: 'src/file.ts',
      lineNumber: 12,
      body: 'Follow up before deleting',
      createdAt: NOW - index,
      side: 'modified'
    }))

    const result = await scanWorkspaceCleanup(
      makeStore({
        baseRef: undefined,
        diffComments
      })
    )

    expect(result.candidates[0]?.localContext).toMatchObject({
      diffCommentCount: 150_000,
      newestDiffCommentAt: NOW
    })
  })

  it('aggregates large cleanup candidate batches without hitting argument limits', async () => {
    listRepoWorktreesMock.mockResolvedValue(buildGitWorktrees(LARGE_WORKTREE_COUNT))

    const result = await scanWorkspaceCleanup(makeStore(), {
      skipGitWorktreeIds: buildWorktreeIds(REPO.id, LARGE_WORKTREE_COUNT)
    })

    expect(getStatusMock).not.toHaveBeenCalled()
    expect(result.errors).toEqual([])
    expect(result.candidates).toHaveLength(LARGE_WORKTREE_COUNT)
    expect(result.candidates[0]).toMatchObject({
      worktreeId: 'repo-1::/repo-feature-0',
      path: '/repo-feature-0',
      branch: 'feature-0',
      tier: 'review',
      git: {
        clean: null,
        checkedAt: null
      }
    })
    expect(result.candidates[LARGE_WORKTREE_COUNT - 1]).toMatchObject({
      worktreeId: `repo-1::/repo-feature-${LARGE_WORKTREE_COUNT - 1}`,
      path: `/repo-feature-${LARGE_WORKTREE_COUNT - 1}`,
      branch: `feature-${LARGE_WORKTREE_COUNT - 1}`
    })
  })

  it('does not expose PR cache state in inactivity cleanup results', async () => {
    const result = await scanWorkspaceCleanup(
      makeStore({
        repos: [REPO, { ...REPO, id: 'repo-2' }]
      })
    )

    expect(result.candidates[0]).toMatchObject({
      tier: 'ready',
      selectedByDefault: true,
      reasons: expect.arrayContaining(['idle-clean'])
    })
    expect(result.candidates[0]).not.toHaveProperty('linkedPR')
  })
})
