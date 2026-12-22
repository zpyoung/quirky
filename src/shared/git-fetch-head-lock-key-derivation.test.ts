import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as path from 'node:path'

const mocks = vi.hoisted(() => ({
  readFile: vi.fn(),
  realpath: vi.fn(),
  stat: vi.fn(),
  runWithGitOperationLock: vi.fn()
}))

vi.mock('node:fs/promises', () => ({
  readFile: mocks.readFile,
  realpath: mocks.realpath,
  stat: mocks.stat
}))
vi.mock('./git-operation-lock', () => ({
  runWithGitOperationLock: mocks.runWithGitOperationLock
}))

import { runWithGitFetchHeadLock } from './git-fetch-head-lock'

const GIT_DIR_ENTRY = { isDirectory: () => true, isFile: () => false }
const GIT_FILE_ENTRY = { isDirectory: () => false, isFile: () => true }

function lockKeys(): string[] {
  return mocks.runWithGitOperationLock.mock.calls.map(([key]) => key as string)
}

/**
 * An on-disk layout keyed by path: a `gitdir:` payload or `commondir` body for
 * every file that exists, and `null` for a `.git` directory. Anything absent throws, so a key
 * derived from a path that exists nowhere cannot silently read a sibling's metadata.
 */
function mockLayout(entries: Record<string, string | null>): void {
  const spell = (target: unknown): string => String(target)
  mocks.stat.mockImplementation(async (target: string) => {
    const entry = entries[spell(target)]
    if (entry === undefined) {
      throw new Error(`ENOENT ${spell(target)}`)
    }
    return entry === null ? GIT_DIR_ENTRY : GIT_FILE_ENTRY
  })
  mocks.readFile.mockImplementation(async (target: string) => {
    const entry = entries[spell(target)]
    if (!entry) {
      throw new Error(`ENOENT ${spell(target)}`)
    }
    return entry
  })
}

describe('FETCH_HEAD lock key derivation', () => {
  beforeEach(() => {
    mocks.readFile.mockReset().mockRejectedValue(new Error('no metadata file'))
    // Identity realpath: the paths under test are already canonical on their host.
    mocks.realpath.mockReset().mockImplementation(async (target: string) => target)
    mocks.stat.mockReset().mockResolvedValue(GIT_DIR_ENTRY)
    mocks.runWithGitOperationLock
      .mockReset()
      .mockImplementation(async (_key, _signal, run) => run())
  })

  it('puts a padded gitfile pointer in the same lane as its bare spelling', async () => {
    mocks.stat.mockResolvedValue(GIT_FILE_ENTRY)
    const gitfile = (payload: string): void => {
      mocks.readFile.mockImplementation(async (target: string) => {
        if (String(target).endsWith('commondir')) {
          throw new Error('no commondir')
        }
        return `gitdir:${payload}\n`
      })
    }

    gitfile(' ../repo/.git/worktrees/wt')
    await runWithGitFetchHeadLock('/work/wt', undefined, async () => 0)
    // git's own read_gitfile_gently strips the padding, so both spellings name one repo.
    gitfile('\t../repo/.git/worktrees/wt  ')
    await runWithGitFetchHeadLock('/work/wt', undefined, async () => 0)

    const keys = lockKeys()
    expect(keys[0]).toBe(path.join('/work/repo/.git/worktrees/wt', 'FETCH_HEAD'))
    expect(keys[1]).toBe(keys[0])
  })

  it("keeps linked worktrees on their main checkout's lane", async () => {
    mockLayout({
      '/repo/.git': null,
      '/workspace/wt-a/.git': 'gitdir: /repo/.git/worktrees/wt-a\n',
      '/workspace/wt-b/.git': 'gitdir: /repo/.git/worktrees/wt-b\n',
      '/repo/.git/worktrees/wt-a/commondir': '../..\n',
      '/repo/.git/worktrees/wt-b/commondir': '../..\n'
    })

    await runWithGitFetchHeadLock('/repo', undefined, async () => 0)
    await runWithGitFetchHeadLock('/workspace/wt-a', undefined, async () => 0)
    await runWithGitFetchHeadLock('/workspace/wt-b', undefined, async () => 0)

    expect(lockKeys()).toEqual(Array(3).fill('/repo/.git/FETCH_HEAD'))
  })

  it("merges an absolute commondir into the main checkout's lane", async () => {
    mockLayout({
      '/repo/.git': null,
      '/workspace/wt/.git': 'gitdir: /repo/.git/worktrees/wt\n',
      '/repo/.git/worktrees/wt/commondir': '/repo/.git\n'
    })

    await runWithGitFetchHeadLock('/repo', undefined, async () => 0)
    await runWithGitFetchHeadLock('/workspace/wt', undefined, async () => 0)

    expect(lockKeys()).toEqual(Array(2).fill('/repo/.git/FETCH_HEAD'))
  })

  it('reads a /mnt pointer as an ordinary directory', async () => {
    mockLayout({ '/work/wt/.git': 'gitdir: /mnt/c/repo/.git/worktrees/wt\n' })

    await runWithGitFetchHeadLock('/work/wt', undefined, async () => 0)

    expect(lockKeys()[0]).toBe('/mnt/c/repo/.git/worktrees/wt/FETCH_HEAD')
  })

  it('rejects promptly while a hung realpath is still pending', async () => {
    let settleRealpath!: (value: string) => void
    mocks.realpath.mockReturnValue(
      new Promise<string>((resolve) => {
        settleRealpath = resolve
      })
    )
    const controller = new AbortController()

    const pending = runWithGitFetchHeadLock('/home/me/repo', controller.signal, async () => 0)
    // A caller-supplied reason must not change how callers classify the failure.
    controller.abort(new TypeError('cancelled by user'))

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    settleRealpath('never observed')
  })

  it('rejects promptly while a hung metadata stat is still pending', async () => {
    let settleStat!: (value: typeof GIT_DIR_ENTRY) => void
    mocks.stat.mockReturnValue(
      new Promise((resolve) => {
        settleStat = resolve
      })
    )
    const controller = new AbortController()

    const pending = runWithGitFetchHeadLock('/home/me/repo', controller.signal, async () => 0)
    await vi.waitFor(() => expect(mocks.stat).toHaveBeenCalled())
    controller.abort()

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    settleStat(GIT_DIR_ENTRY)
  })
})
