/**
 * Regression tests for repos:add + git worktrees.
 *
 * A linked worktree reports itself as its own `--show-toplevel`, so the path-based dedupe in
 * addLocalRepoFromPath cannot see that it belongs to an already-tracked repo. Adding it anyway
 * produced a second ready ProjectHostSetup on the same project and host — a duplicate "Local Mac"
 * run-target row pointing at a transient worktree path.
 */

import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { Repo } from '../../shared/repo-types'

const {
  mockStore,
  isGitRepoMock,
  getGitRepoRootMock,
  getLinkedWorktreeMainRepoRootMock,
  invalidateAuthorizedRootsCacheMock,
  prepareLocalWorktreeRootForRepoMock,
  detectRepoIconAndUpstreamMock
} = vi.hoisted(() => ({
  mockStore: {
    getRepos: vi.fn().mockReturnValue([]),
    addRepo: vi.fn(),
    getRepo: vi.fn(),
    updateRepo: vi.fn()
  },
  isGitRepoMock: vi.fn().mockReturnValue(true),
  getGitRepoRootMock: vi.fn(),
  getLinkedWorktreeMainRepoRootMock: vi.fn(),
  invalidateAuthorizedRootsCacheMock: vi.fn(),
  prepareLocalWorktreeRootForRepoMock: vi.fn(),
  detectRepoIconAndUpstreamMock: vi.fn()
}))

vi.mock('../git/repo', () => ({
  isGitRepo: isGitRepoMock,
  inspectGitRepoAccessAsync: vi.fn((path: string) => ({ isRepo: isGitRepoMock(path) })),
  inspectGitRepoForRegistrationAsync: vi.fn((path: string) => ({
    isRepo: isGitRepoMock(path),
    rootPath: getGitRepoRootMock(path),
    mainRepoPath: getLinkedWorktreeMainRepoRootMock(path)
  })),
  getGitRepoRoot: getGitRepoRootMock,
  getGitRepoRootAsync: getGitRepoRootMock,
  getLinkedWorktreeMainRepoRoot: getLinkedWorktreeMainRepoRootMock,
  getRepoName: vi.fn().mockImplementation((path: string) => path.split('/').pop()),
  getBaseRefDefault: vi.fn().mockResolvedValue('origin/main'),
  searchBaseRefs: vi.fn().mockResolvedValue([])
}))

vi.mock('../repo-icon-autodetect', () => ({
  detectRepoIconAndUpstream: detectRepoIconAndUpstreamMock
}))

vi.mock('../ipc/registered-worktree-roots-cache', () => ({
  invalidateAuthorizedRootsCache: invalidateAuthorizedRootsCacheMock
}))

vi.mock('../worktree-root-preparation', () => ({
  prepareLocalWorktreeRootForRepo: prepareLocalWorktreeRootForRepoMock
}))

import { RuntimeRepositoryRegistrationController } from './runtime-repository-registration-controller'
import type { RuntimeStore } from './runtime-store-contract'

const MAIN_CHECKOUT = '/Users/dev/projects/quirky'
const LINKED_WORKTREE = '/Users/dev/quirky/workspaces/quirky/pr-3235'

type AddResult = { repo: Repo }

describe('runtime project add with git worktrees', () => {
  const controller = new RuntimeRepositoryRegistrationController({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: add() reads only these store members.
    getStore: () => mockStore as unknown as RuntimeStore,
    invalidateResolvedWorktrees: () => {},
    invalidateWorktreeScan: () => {},
    notifyReposChanged: () => {}
  })

  const trackedMainRepo = (): Repo =>
    ({
      id: 'main-repo-id',
      path: MAIN_CHECKOUT,
      displayName: 'quirky',
      badgeColor: '#ef4444',
      addedAt: 1,
      kind: 'git'
    }) as Repo

  const callAdd = async (args: { path: string; kind?: 'git' | 'folder' }): Promise<AddResult> => ({
    repo: await controller.add(args.path, args.kind)
  })

  beforeEach(() => {
    mockStore.getRepos.mockReset().mockReturnValue([])
    mockStore.addRepo.mockReset()
    isGitRepoMock.mockReset().mockReturnValue(true)
    // A linked worktree is its own toplevel — this is exactly why path dedupe alone misses it.
    getGitRepoRootMock.mockReset().mockImplementation((path: string) => path)
    getLinkedWorktreeMainRepoRootMock.mockReset().mockReturnValue(null)
    detectRepoIconAndUpstreamMock.mockReset().mockResolvedValue({})
    invalidateAuthorizedRootsCacheMock.mockReset()
    prepareLocalWorktreeRootForRepoMock.mockReset().mockResolvedValue(undefined)
  })

  it('returns the tracked main checkout instead of adding its linked worktree', async () => {
    mockStore.getRepos.mockReturnValue([trackedMainRepo()])
    getLinkedWorktreeMainRepoRootMock.mockReturnValue(MAIN_CHECKOUT)

    const result = await callAdd({ path: LINKED_WORKTREE })

    expect(result).toEqual({ repo: expect.objectContaining({ id: 'main-repo-id' }) })
    expect(mockStore.addRepo).not.toHaveBeenCalled()
  })

  it('matches the tracked main checkout across path separator differences', async () => {
    mockStore.getRepos.mockReturnValue([
      { ...trackedMainRepo(), path: '/Users/dev/projects/quirky/' } as Repo
    ])
    getLinkedWorktreeMainRepoRootMock.mockReturnValue(MAIN_CHECKOUT)

    const result = await callAdd({ path: LINKED_WORKTREE })

    expect(result).toEqual({ repo: expect.objectContaining({ id: 'main-repo-id' }) })
    expect(mockStore.addRepo).not.toHaveBeenCalled()
  })

  it('still adds a linked worktree whose main checkout is not tracked', async () => {
    mockStore.getRepos.mockReturnValue([])
    getLinkedWorktreeMainRepoRootMock.mockReturnValue(MAIN_CHECKOUT)

    const result = await callAdd({ path: LINKED_WORKTREE })

    expect(mockStore.addRepo).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ repo: expect.objectContaining({ path: LINKED_WORKTREE }) })
  })

  it('adds a normal repo when git reports it is not a linked worktree', async () => {
    mockStore.getRepos.mockReturnValue([trackedMainRepo()])
    getLinkedWorktreeMainRepoRootMock.mockReturnValue(null)

    const result = await callAdd({ path: '/Users/dev/projects/other' })

    expect(mockStore.addRepo).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ repo: expect.objectContaining({ path: '/Users/dev/projects/other' }) })
  })

  it('does not consult worktree detection for folder projects', async () => {
    mockStore.getRepos.mockReturnValue([trackedMainRepo()])

    await callAdd({ path: '/Users/dev/notes', kind: 'folder' })

    expect(isGitRepoMock).not.toHaveBeenCalled()
    expect(getGitRepoRootMock).not.toHaveBeenCalled()
    expect(getLinkedWorktreeMainRepoRootMock).not.toHaveBeenCalled()
    expect(mockStore.addRepo).toHaveBeenCalledTimes(1)
  })

  it.each(['git', 'folder'] as const)(
    'deduplicates concurrent %s registrations after pending icon discovery',
    async (kind) => {
      const repos: Repo[] = []
      mockStore.getRepos.mockImplementation(() => repos)
      mockStore.addRepo.mockImplementation((repo: Repo) => repos.push(repo))
      const releases: (() => void)[] = []
      detectRepoIconAndUpstreamMock.mockImplementation(
        () => new Promise((resolve) => releases.push(() => resolve({})))
      )
      const first = callAdd({ path: MAIN_CHECKOUT, kind })
      const second = callAdd({ path: MAIN_CHECKOUT, kind })
      await vi.waitFor(() => expect(releases).toHaveLength(2))
      releases[0]()
      const winner = await first
      releases[1]()
      expect(await second).toEqual(winner)
      expect(repos).toHaveLength(1)
      expect(mockStore.addRepo).toHaveBeenCalledTimes(1)
    }
  )

  it('returns a main checkout added while linked-worktree icon discovery is pending', async () => {
    let release: () => void = () => {}
    detectRepoIconAndUpstreamMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({})
        })
    )
    getLinkedWorktreeMainRepoRootMock.mockReturnValue(MAIN_CHECKOUT)
    const pending = callAdd({ path: LINKED_WORKTREE })
    await vi.waitFor(() => expect(detectRepoIconAndUpstreamMock).toHaveBeenCalled())
    mockStore.getRepos.mockReturnValue([trackedMainRepo()])
    release()
    expect(await pending).toEqual({ repo: expect.objectContaining({ id: 'main-repo-id' }) })
    expect(mockStore.addRepo).not.toHaveBeenCalled()
  })

  it('does not match a folder record sitting on the main-checkout path', async () => {
    mockStore.getRepos.mockReturnValue([
      { ...trackedMainRepo(), id: 'folder-repo-id', kind: 'folder' } as Repo
    ])
    getLinkedWorktreeMainRepoRootMock.mockReturnValue(MAIN_CHECKOUT)

    const result = await callAdd({ path: LINKED_WORKTREE })

    expect(mockStore.addRepo).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ repo: expect.objectContaining({ path: LINKED_WORKTREE }) })
  })

  it('does not match a tracked SSH repo that shares the local main-checkout path', async () => {
    mockStore.getRepos.mockReturnValue([
      { ...trackedMainRepo(), id: 'ssh-repo-id', connectionId: 'builder' } as Repo
    ])
    getLinkedWorktreeMainRepoRootMock.mockReturnValue(MAIN_CHECKOUT)

    const result = await callAdd({ path: LINKED_WORKTREE })

    expect(mockStore.addRepo).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ repo: expect.objectContaining({ path: LINKED_WORKTREE }) })
  })
})
