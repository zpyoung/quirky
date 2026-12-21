/**
 * Creating a project from scratch (quirky#763).
 *
 * Pins the invariants that matter here:
 *   - Name validation catches empty/slash/./.. before any fs I/O.
 *   - Empty pre-existing directories are accepted; non-empty ones are not.
 *   - Only directories we create ourselves are removed on rollback — a folder
 *     the user picked must survive a failure so they can retry.
 *   - Git repos get an empty initial commit; without it, HEAD has no branch.
 */

import { describe, expect, it, vi, beforeEach } from 'vitest'
import { join } from 'node:path'
import { DEFAULT_REPO_BADGE_COLOR, getDefaultWorkspaceDir } from '../../shared/constants'

const {
  mockStore,
  mkdirMock,
  accessMock,
  readdirMock,
  rmMock,
  gitExecFileAsyncMock,
  homedirMock,
  invalidateAuthorizedRootsCacheMock,
  prepareLocalWorktreeRootForRepoMock
} = vi.hoisted(() => ({
  mockStore: {
    getRepos: vi.fn().mockReturnValue([]),
    addRepo: vi.fn(),
    getRepo: vi.fn(),
    updateRepo: vi.fn(),
    getSettings: vi.fn()
  },
  mkdirMock: vi.fn(),
  accessMock: vi.fn(),
  readdirMock: vi.fn(),
  rmMock: vi.fn(),
  gitExecFileAsyncMock: vi.fn(),
  homedirMock: vi.fn(),
  invalidateAuthorizedRootsCacheMock: vi.fn(),
  prepareLocalWorktreeRootForRepoMock: vi.fn()
}))

vi.mock('node:fs/promises', () => ({
  mkdir: mkdirMock,
  stat: accessMock,
  readdir: readdirMock,
  rm: rmMock,
  realpath: async (path: string) => path
}))

// `availableParallelism` is read at module load by the git admission scheduler,
// which this module graph reaches; a partial `os` mock breaks that import.
vi.mock('node:os', () => ({
  homedir: homedirMock,
  availableParallelism: () => 8
}))

vi.mock('../git/runner', () => ({
  gitExecFileAsync: gitExecFileAsyncMock,
  gitSpawn: vi.fn()
}))

vi.mock('../git/repo', () => ({
  isGitRepo: vi.fn().mockReturnValue(true),
  getRepoName: vi.fn().mockImplementation((path: string) => path.split('/').pop()),
  getBaseRefDefault: vi.fn().mockResolvedValue('origin/main'),
  searchBaseRefs: vi.fn().mockResolvedValue([])
}))

vi.mock('../ipc/registered-worktree-roots-cache', () => ({
  invalidateAuthorizedRootsCache: invalidateAuthorizedRootsCacheMock
}))

vi.mock('../worktree-root-preparation', () => ({
  prepareLocalWorktreeRootForRepo: prepareLocalWorktreeRootForRepoMock
}))

import { RuntimeRepositoryRegistrationController } from './runtime-repository-registration-controller'
import type { RuntimeStore } from './runtime-store-contract'

type CreateArgs = { parentPath: string; name: string; kind: 'git' | 'folder' }
type CreateResult = Awaited<ReturnType<RuntimeRepositoryRegistrationController['create']>>

describe('runtime project creation', () => {
  const notifyReposChanged = vi.fn()
  const controller = new RuntimeRepositoryRegistrationController({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: create() reads only these store members.
    getStore: () => mockStore as unknown as RuntimeStore,
    invalidateResolvedWorktrees: () => {},
    invalidateWorktreeScan: () => {},
    notifyReposChanged
  })
  const directory = { isDirectory: () => true }
  const missing = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  const tmpPath = (...segments: string[]): string => join('/tmp', ...segments)
  const defaultProjectParent = join('/Users/alice', 'quirky', 'projects')
  // The value a fresh install seeds Settings -> Workspace Directory with.
  const defaultWorkspaceDir = getDefaultWorkspaceDir('/Users/alice')

  const callCreate = (args: CreateArgs): Promise<CreateResult> =>
    controller.create(args.parentPath, args.name, args.kind)
  const callDefaultCreateProjectParent = async (): Promise<string> =>
    controller.defaultCreateParent()

  beforeEach(() => {
    mockStore.getRepos.mockReset().mockReturnValue([])
    mockStore.addRepo.mockReset()
    mockStore.getSettings.mockReset().mockReturnValue({ workspaceDir: defaultWorkspaceDir })
    notifyReposChanged.mockReset()
    invalidateAuthorizedRootsCacheMock.mockReset()
    prepareLocalWorktreeRootForRepoMock.mockReset().mockResolvedValue(undefined)

    // Default baseline: target does NOT exist yet, mkdir succeeds, git OK.
    accessMock.mockReset().mockRejectedValue(missing())
    readdirMock.mockReset().mockResolvedValue([])
    mkdirMock.mockReset().mockResolvedValue(undefined)
    rmMock.mockReset().mockResolvedValue(undefined)
    gitExecFileAsyncMock.mockReset().mockResolvedValue({ stdout: '', stderr: '' })
    homedirMock.mockReset().mockReturnValue('/Users/alice')
  })

  it('suggests the home-backed create-project default', async () => {
    await expect(callDefaultCreateProjectParent()).resolves.toBe(defaultProjectParent)
  })

  // ── create-project default parent (quirky#14767) ────────────────────

  it('defaults new projects to a configured Workspace Directory', async () => {
    mockStore.getSettings.mockReturnValue({ workspaceDir: '/Volumes/Work/PROJECTS' })
    await expect(callDefaultCreateProjectParent()).resolves.toBe('/Volumes/Work/PROJECTS')
  })

  it('prefers the local host override over the client-default workspace directory', async () => {
    mockStore.getSettings.mockReturnValue({
      workspaceDir: '/Volumes/Work/PROJECTS',
      hostSettingOverrides: { local: { defaultWorktreeLocation: '/Volumes/Work/code' } }
    })
    await expect(callDefaultCreateProjectParent()).resolves.toBe('/Volumes/Work/code')
  })

  it.each([undefined, '', '   '])(
    'falls back to ~/quirky/projects for a blank workspace directory: %p',
    async (workspaceDir) => {
      mockStore.getSettings.mockReturnValue({ workspaceDir })
      await expect(callDefaultCreateProjectParent()).resolves.toBe(defaultProjectParent)
    }
  )

  // Why: workspaceDir is seeded, never blank, so the seeded value is not a user
  // choice. Honouring it would move every existing user's new projects into the
  // worktree root, where each project would host its own worktrees inside itself.
  it('ignores the seeded workspace directory that the user never changed', async () => {
    mockStore.getSettings.mockReturnValue({ workspaceDir: defaultWorkspaceDir })
    await expect(callDefaultCreateProjectParent()).resolves.toBe(defaultProjectParent)
  })

  it('ignores the seeded workspace directory spelled with a trailing separator', async () => {
    mockStore.getSettings.mockReturnValue({ workspaceDir: `${defaultWorkspaceDir}/` })
    await expect(callDefaultCreateProjectParent()).resolves.toBe(defaultProjectParent)
  })

  // ── input validation ──────────────────────────────────────────────

  it('rejects empty names', async () => {
    const result = await callCreate({ parentPath: '/tmp', name: '   ', kind: 'git' })
    expect(result).toEqual({ error: 'Name cannot be empty' })
    expect(mkdirMock).not.toHaveBeenCalled()
  })

  it('rejects names containing a forward slash', async () => {
    const result = await callCreate({ parentPath: '/tmp', name: 'foo/bar', kind: 'git' })
    expect(result).toMatchObject({ error: expect.stringContaining('slash') })
    expect(mkdirMock).not.toHaveBeenCalled()
  })

  it('rejects names containing a backslash', async () => {
    const result = await callCreate({ parentPath: '/tmp', name: 'foo\\bar', kind: 'git' })
    expect(result).toMatchObject({ error: expect.stringContaining('slash') })
    expect(mkdirMock).not.toHaveBeenCalled()
  })

  it('rejects "." and ".." as names', async () => {
    for (const name of ['.', '..']) {
      mkdirMock.mockClear()
      const result = await callCreate({ parentPath: '/tmp', name, kind: 'git' })
      expect(result).toMatchObject({ error: expect.stringContaining('slash') })
      expect(mkdirMock).not.toHaveBeenCalled()
    }
  })

  it('rejects empty parent path', async () => {
    const result = await callCreate({ parentPath: '   ', name: 'project', kind: 'git' })
    expect(result).toEqual({ error: 'Parent directory is required' })
    expect(mkdirMock).not.toHaveBeenCalled()
  })

  // ── existing-directory handling ───────────────────────────────────

  it('rejects a non-empty existing directory without creating the target', async () => {
    accessMock.mockResolvedValueOnce(directory)
    readdirMock.mockResolvedValueOnce(['README.md', '.DS_Store'])

    const result = await callCreate({ parentPath: '/tmp', name: 'busy', kind: 'git' })

    expect(result).toMatchObject({ error: expect.stringContaining('not empty') })
    expect(mkdirMock).toHaveBeenCalledWith('/tmp', { recursive: true })
    expect(mkdirMock).not.toHaveBeenCalledWith('/tmp/busy', expect.anything())
    expect(mockStore.addRepo).not.toHaveBeenCalled()
  })

  it('accepts an empty existing directory and does not create the target', async () => {
    accessMock.mockResolvedValueOnce(directory)
    readdirMock.mockResolvedValueOnce([])

    const result = await callCreate({ parentPath: '/tmp', name: 'empty', kind: 'folder' })

    expect(mkdirMock).toHaveBeenCalledWith('/tmp', { recursive: true })
    expect(mkdirMock).not.toHaveBeenCalledWith('/tmp/empty', expect.anything())
    expect(mockStore.addRepo).toHaveBeenCalledWith(
      expect.objectContaining({ path: tmpPath('empty'), kind: 'folder' })
    )
    expect(result).toHaveProperty('repo.kind', 'folder')
  })

  it('creates a missing directory with mkdir', async () => {
    // accessMock rejects by default → path does not exist
    await callCreate({ parentPath: '/tmp', name: 'brand-new', kind: 'folder' })

    expect(mkdirMock).toHaveBeenNthCalledWith(1, '/tmp', { recursive: true })
    expect(mkdirMock).toHaveBeenNthCalledWith(2, tmpPath('brand-new'), { recursive: false })
  })

  it('creates a missing default parent before creating the project directory', async () => {
    const result = await callCreate({
      parentPath: defaultProjectParent,
      name: 'first-project',
      kind: 'folder'
    })

    expect(mkdirMock).toHaveBeenNthCalledWith(1, defaultProjectParent, {
      recursive: true
    })
    expect(mkdirMock).toHaveBeenNthCalledWith(2, join(defaultProjectParent, 'first-project'), {
      recursive: false
    })
    expect(result).toHaveProperty('repo.path', join(defaultProjectParent, 'first-project'))
  })

  // ── plain folder happy path ───────────────────────────────────────

  it('creates a plain folder without running any git commands', async () => {
    const result = await callCreate({ parentPath: '/tmp', name: 'plain', kind: 'folder' })

    expect(gitExecFileAsyncMock).not.toHaveBeenCalled()
    expect(mockStore.addRepo).toHaveBeenCalledWith(
      expect.objectContaining({
        path: tmpPath('plain'),
        displayName: 'plain',
        kind: 'folder'
      })
    )
    expect(result).toHaveProperty('repo.kind', 'folder')
  })

  it('defaults create badgeColor to DEFAULT_REPO_BADGE_COLOR', async () => {
    const result = await callCreate({ parentPath: '/tmp', name: 'default-color', kind: 'folder' })

    expect(mockStore.addRepo).toHaveBeenCalledWith(
      expect.objectContaining({ badgeColor: DEFAULT_REPO_BADGE_COLOR })
    )
    expect(result).toHaveProperty('repo.badgeColor', DEFAULT_REPO_BADGE_COLOR)
  })

  // ── git repo happy path ───────────────────────────────────────────

  it('creates a git repo with an empty initial commit (in order)', async () => {
    const result = await callCreate({ parentPath: '/tmp', name: 'gitproj', kind: 'git' })

    expect(mkdirMock).toHaveBeenNthCalledWith(1, '/tmp', { recursive: true })
    expect(mkdirMock).toHaveBeenNthCalledWith(2, tmpPath('gitproj'), { recursive: false })
    expect(gitExecFileAsyncMock).toHaveBeenNthCalledWith(1, ['init'], { cwd: tmpPath('gitproj') })
    expect(gitExecFileAsyncMock).toHaveBeenNthCalledWith(
      2,
      ['commit', '--allow-empty', '-m', 'Initial commit'],
      { cwd: tmpPath('gitproj') }
    )
    expect(mockStore.addRepo).toHaveBeenCalledWith(
      expect.objectContaining({
        path: tmpPath('gitproj'),
        displayName: 'gitproj',
        kind: 'git'
      })
    )
    expect(result).toHaveProperty('repo.kind', 'git')
  })

  // ── rollback semantics ────────────────────────────────────────────

  it('rolls back the directory it just created when git init fails', async () => {
    gitExecFileAsyncMock.mockReset().mockRejectedValueOnce(new Error('git init blew up'))

    const result = await callCreate({ parentPath: '/tmp', name: 'broken', kind: 'git' })

    expect(rmMock).toHaveBeenCalledWith(tmpPath('broken'), { recursive: true, force: true })
    expect(mockStore.addRepo).not.toHaveBeenCalled()
    expect(result).toMatchObject({ error: expect.stringContaining('Failed to initialize') })
  })

  it('does NOT rm a pre-existing empty directory when git init fails', async () => {
    // Pretend the directory already existed (and is empty) — user pre-created it.
    accessMock.mockResolvedValueOnce(directory)
    readdirMock.mockResolvedValueOnce([])
    gitExecFileAsyncMock.mockReset().mockRejectedValueOnce(new Error('git init blew up'))

    const result = await callCreate({ parentPath: '/tmp', name: 'preexisting', kind: 'git' })

    expect(rmMock).not.toHaveBeenCalled()
    expect(mockStore.addRepo).not.toHaveBeenCalled()
    expect(result).toMatchObject({ error: expect.stringContaining('Failed to initialize') })
  })

  it('surfaces an "initialize"-flavored error when git init itself fails', async () => {
    // First git call (init) rejects — the commit step never runs.
    gitExecFileAsyncMock.mockReset().mockRejectedValueOnce(new Error('init broke'))

    const result = await callCreate({ parentPath: '/tmp', name: 'initfail', kind: 'git' })

    expect(rmMock).toHaveBeenCalledWith(tmpPath('initfail'), { recursive: true, force: true })
    expect(mockStore.addRepo).not.toHaveBeenCalled()
    // Loose match — handler distinguishes init vs commit failures, and we want
    // to tolerate small wording tweaks as long as it still mentions "initialize".
    expect(result).toMatchObject({ error: expect.stringContaining('initialize') })
  })

  it('rolls back directory when git commit fails (not just init)', async () => {
    // init resolves, commit rejects — the failure must still trigger rollback
    // and surface a commit-flavored error (distinct from the init-failure path).
    gitExecFileAsyncMock
      .mockReset()
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
      .mockRejectedValueOnce(new Error('commit broke'))

    const result = await callCreate({ parentPath: '/tmp', name: 'commitfail', kind: 'git' })

    expect(rmMock).toHaveBeenCalledWith(tmpPath('commitfail'), { recursive: true, force: true })
    expect(mockStore.addRepo).not.toHaveBeenCalled()
    expect(result).toMatchObject({ error: expect.stringContaining('commit') })
  })

  it('strips only .git/ when commit fails in a pre-existing empty folder', async () => {
    // User pre-created an empty folder; git init succeeded, commit failed.
    // The folder itself must survive (user owns it) but the half-init'd
    // .git/ should be removed so the folder looks untouched.
    accessMock.mockResolvedValueOnce(directory)
    readdirMock.mockResolvedValueOnce([])
    gitExecFileAsyncMock
      .mockReset()
      .mockResolvedValueOnce({ stdout: '', stderr: '' })
      .mockRejectedValueOnce(new Error('commit broke'))

    const result = await callCreate({ parentPath: '/tmp', name: 'pre-existing', kind: 'git' })

    expect(rmMock).toHaveBeenCalledWith(tmpPath('pre-existing', '.git'), {
      recursive: true,
      force: true
    })
    expect(rmMock).not.toHaveBeenCalledWith(tmpPath('pre-existing'), {
      recursive: true,
      force: true
    })
    expect(mockStore.addRepo).not.toHaveBeenCalled()
    expect(result).toMatchObject({ error: expect.stringContaining('commit') })
  })

  // ── friendly messaging ────────────────────────────────────────────

  it('surfaces a friendly message when git author identity is missing', async () => {
    gitExecFileAsyncMock
      .mockReset()
      .mockResolvedValueOnce({ stdout: '', stderr: '' }) // git init
      .mockRejectedValueOnce(
        new Error('Please tell me who you are. Run git config --global user.email ...')
      )

    const result = await callCreate({ parentPath: '/tmp', name: 'authorless', kind: 'git' })

    expect(rmMock).toHaveBeenCalledWith(tmpPath('authorless'), { recursive: true, force: true })
    expect(mockStore.addRepo).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      error: expect.stringContaining('Git author identity is not configured')
    })
  })

  // ── renderer notification ─────────────────────────────────────────

  it('announces the catalog change after a successful create', async () => {
    await callCreate({ parentPath: '/tmp', name: 'notified', kind: 'folder' })
    expect(notifyReposChanged).toHaveBeenCalled()
  })

  // ── authorized-roots cache refresh ────────────────────────────────

  it('invalidates the authorized-roots cache after a successful folder create', async () => {
    // Direct repo roots come from store state; invalidation clears stale linked
    // roots without scanning every existing repo during creation.
    await callCreate({ parentPath: '/tmp', name: 'rooted', kind: 'folder' })
    expect(invalidateAuthorizedRootsCacheMock).toHaveBeenCalledTimes(1)
  })

  it('prepares the worktree root after a successful git repo create', async () => {
    await callCreate({ parentPath: '/tmp', name: 'root-prep', kind: 'git' })

    expect(prepareLocalWorktreeRootForRepoMock).toHaveBeenCalledWith(
      mockStore,
      expect.objectContaining({ path: tmpPath('root-prep'), kind: 'git' })
    )
  })

  it('does NOT rebuild the authorized-roots cache on a validation failure', async () => {
    const result = await callCreate({ parentPath: '/tmp', name: '   ', kind: 'git' })
    expect(result).toEqual({ error: 'Name cannot be empty' })
    expect(invalidateAuthorizedRootsCacheMock).not.toHaveBeenCalled()
  })

  it('does NOT rebuild the authorized-roots cache when dedup short-circuits', async () => {
    const existing = { id: 'abc', path: tmpPath('dupe2'), displayName: 'dupe2', kind: 'git' }
    mockStore.getRepos.mockReturnValue([existing])

    await callCreate({ parentPath: '/tmp', name: 'dupe2', kind: 'git' })

    expect(invalidateAuthorizedRootsCacheMock).not.toHaveBeenCalled()
  })

  // ── dedup-by-path ─────────────────────────────────────────────────

  it('returns the existing repo when one already lives at the target path', async () => {
    const existing = { id: 'abc', path: tmpPath('dupe'), displayName: 'dupe', kind: 'git' }
    mockStore.getRepos.mockReturnValue([existing])

    const result = await callCreate({ parentPath: '/tmp', name: 'dupe', kind: 'git' })

    expect(result).toEqual({ repo: existing })
    // Short-circuit before any fs or git work.
    expect(mkdirMock).not.toHaveBeenCalled()
    expect(gitExecFileAsyncMock).not.toHaveBeenCalled()
    expect(mockStore.addRepo).not.toHaveBeenCalled()
  })

  it('returns existing badgeColor unchanged on create dedupe', async () => {
    const existing = {
      id: 'abc',
      path: tmpPath('dupe-color'),
      displayName: 'dupe-color',
      kind: 'git',
      badgeColor: '#ef4444'
    }
    mockStore.getRepos.mockReturnValue([existing])

    const result = await callCreate({ parentPath: '/tmp', name: 'dupe-color', kind: 'git' })

    expect(result).toEqual({ repo: existing })
    expect(result).toHaveProperty('repo.badgeColor', '#ef4444')
    expect(mockStore.addRepo).not.toHaveBeenCalled()
  })
})
