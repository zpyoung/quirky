import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rename, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../shared/repo-types'
import { removeTree } from '../../shared/windows-transient-lock-removal'
import { listWorktreesStrict } from '../git/worktree'
import { acquireWatcherRemovalGate, beginTerminalInstall } from '../ipc/watcher-removal-gate'
import {
  readWorkspaceCleanupRemovalEvidence,
  workspaceCleanupReviewCurrent
} from '../workspace-cleanup-removal-review'
import { waitForPendingWorktreeRemoval } from '../worktree-background-removal'
import { removeRuntimeRegisteredLocalWorktree } from './runtime-registered-local-worktree-removal'
import type { RuntimeStore } from './runtime-store-contract'

const execFileAsync = promisify(execFile)
let root: string
let repo: Repo
let checkout: string

async function git(args: string[], cwd = repo.path): Promise<string> {
  return (await execFileAsync('git', args, { cwd })).stdout.trim()
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'quirky-cleanup-review-')))
  checkout = join(root, 'checkout')
  repo = { id: 'repo', path: join(root, 'repo'), displayName: 'repo', badgeColor: '', addedAt: 0 }
  await mkdir(repo.path)
  await git(['init', '-q'])
  await git(['config', 'user.email', 'cleanup@example.invalid'])
  await git(['config', 'user.name', 'Cleanup Review'])
  await git(['config', 'maintenance.auto', 'false'])
  await git(['config', 'core.hooksPath', join(root, 'no-hooks')])
  await git(['config', 'commit.gpgSign', 'false'])
  await writeFile(join(repo.path, 'seed.txt'), 'seed\n')
  await git(['add', 'seed.txt'])
  await git(['commit', '-qm', 'seed'])
  await git(['worktree', 'add', '-qb', 'cleanup', checkout])
  const upstream = join(root, 'upstream.git')
  await git(['clone', '--bare', '.', upstream])
  await git(['remote', 'add', 'origin', upstream])
  await git(['fetch', 'origin', 'HEAD:refs/remotes/origin/seed'])
  // Age filesystem writes past the coarse-timestamp safety margin without a real-time wait.
  const now = Date.now.bind(Date)
  vi.spyOn(Date, 'now').mockImplementation(() => now() + 5_000)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await removeTree(root)
})

async function removeReviewed(receipt: string, stopPtys: () => Promise<void> = async () => {}) {
  const worktree = (await listWorktreesStrict(repo.path)).find(({ path }) => path === checkout)
  if (!worktree) {
    throw new Error('Scratch checkout is not registered')
  }
  const store = { getRepo: () => repo, getRepos: () => [repo], getWorktreeMeta: () => undefined }
  return removeRuntimeRegisteredLocalWorktree({
    repo,
    target: { id: `${repo.id}::${checkout}`, repoId: repo.id, path: checkout },
    registeredWorktree: worktree,
    removedPushTarget: undefined,
    // SAFETY: ref cleanup returns before any store operation when there is no push target.
    store: store as unknown as RuntimeStore,
    localOptions: {},
    hasLocalOptions: false,
    force: true,
    runHooks: false,
    assertReviewCurrent: workspaceCleanupReviewCurrent(() => repo, checkout, receipt),
    allowFailedArchiveHook: false,
    allowUnverifiedPtyStop: false,
    deleteBranch: false,
    acquireWatcherRemoval: async (path) => {
      const gate = acquireWatcherRemovalGate(path)
      return { finish: async () => gate.release() }
    },
    stopPtys,
    closeWatchers: async () => {},
    preserveBranchHead: (result) => result ?? {},
    finishRemoval: () => {},
    onRemoved: () => {},
    publish: () => {}
  })
}

async function readReview() {
  const evidence = await readWorkspaceCleanupRemovalEvidence(repo, checkout, true)
  if (!evidence.removalReceipt) {
    throw new Error(`Scratch checkout could not be reviewed: ${JSON.stringify(evidence.status)}`)
  }
  return { ...evidence, removalReceipt: evidence.removalReceipt }
}

describe('owner-reviewed workspace cleanup on real Git', () => {
  async function commitLocalOnly() {
    await writeFile(join(checkout, 'local-only.txt'), 'keep this commit\n')
    await git(['add', 'local-only.txt'], checkout)
    await git(['commit', '-qm', 'local-only'], checkout)
    return git(['rev-parse', 'HEAD'], checkout)
  }

  it.each(['before teardown', 'during teardown'])(
    'refuses forced cleanup when HEAD becomes unpushed %s',
    async (when) => {
      const reviewed = await readReview()
      expect(reviewed.status.entries).toEqual([])
      expect(reviewed.unpushedCommitCount).toBe(0)
      let head: string | undefined
      const stopPtys = vi.fn(async () => {
        head = await commitLocalOnly()
      })
      if (when === 'before teardown') {
        head = await commitLocalOnly()
      }

      await expect(removeReviewed(reviewed.removalReceipt, stopPtys)).rejects.toThrow(
        'This workspace has unpushed commits. Bulk cleanup left it in place.'
      )
      expect(stopPtys).toHaveBeenCalledTimes(when === 'before teardown' ? 0 : 1)
      const current = await readWorkspaceCleanupRemovalEvidence(repo, checkout, true)
      expect(current.status.entries).toEqual([])
      expect(head).toMatch(/^[0-9a-f]+$/)
      expect(current.status.head).toBe(head)
      expect(current.unpushedCommitCount).toBe(1)
      expect(current.removalReceipt).toBeUndefined()
      expect(await readFile(join(checkout, 'local-only.txt'), 'utf8')).toBe('keep this commit\n')
      expect((await listWorktreesStrict(repo.path)).some(({ path }) => path === checkout)).toBe(
        true
      )
    }
  )

  it('requires fresh remote-tracking evidence even when the reviewed HEAD did not move', async () => {
    const reviewed = await readReview()
    await git(['update-ref', '-d', 'refs/remotes/origin/seed'])

    await expect(removeReviewed(reviewed.removalReceipt)).rejects.toThrow('has unpushed commits')
    expect(await git(['rev-parse', 'HEAD'], checkout)).toBe(reviewed.status.head)
    expect(await readFile(join(checkout, 'seed.txt'), 'utf8')).toBe('seed\n')
  })
  it.each(['staged', 'unstaged', 'untracked'] as const)(
    'requires a new review when a %s edit changes during PTY teardown',
    async (area) => {
      const relative = area === 'untracked' ? 'new.txt' : 'seed.txt'
      const file = join(checkout, relative)
      const write = async (text: string) => {
        await writeFile(file, text)
        await utimes(file, 100, 100)
        if (area === 'staged') {
          await git(['add', relative], checkout)
        }
      }
      await write('first edit\n')
      const reviewed = await readReview()
      expect(reviewed.status.entries).toEqual([expect.objectContaining({ path: relative, area })])

      await expect(
        removeReviewed(reviewed.removalReceipt, () => write('later edit\n'))
      ).rejects.toThrow('Workspace changed after confirmation')
      const current = await readReview()
      expect(current.status.entries).toEqual(reviewed.status.entries)
      expect(current.dirtyFingerprint).not.toBe(reviewed.dirtyFingerprint)
      expect(await readFile(file, 'utf8')).toBe('later edit\n')
      expect(await git(['branch', '--show-current'], checkout)).toBe('cleanup')
      expect(waitForPendingWorktreeRemoval(`${repo.id}::${checkout}`)).toBeUndefined()
      beginTerminalInstall(checkout)()

      // Only the new owner review can authorize deleting the still-registered scratch checkout.
      await removeReviewed(current.removalReceipt)
      await expect(readFile(file, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
      expect((await listWorktreesStrict(repo.path)).some(({ path }) => path === checkout)).toBe(
        false
      )
    }
  )

  it.each(['clean', 'same dirty evidence'])(
    'keeps a path replacement with the same branch and HEAD (%s)',
    async (state) => {
      const old = join(root, 'original')
      if (state !== 'clean') {
        await git(['rm', 'seed.txt'], checkout)
      }
      const reviewed = await readReview()
      await rename(checkout, old)
      await mkdir(checkout)
      await rename(join(old, '.git'), join(checkout, '.git'))
      if (state === 'clean') {
        await writeFile(join(checkout, 'seed.txt'), 'seed\n')
      }
      const rescanned = await readReview()
      expect(rescanned.status.entries).toEqual(reviewed.status.entries)
      expect(rescanned.status.head).toBe(reviewed.status.head)
      expect(rescanned.status.branch).toBe(reviewed.status.branch)
      expect(rescanned.dirtyFingerprint).toBe(reviewed.dirtyFingerprint)
      expect(rescanned.removalReceipt).not.toBe(reviewed.removalReceipt)

      await expect(removeReviewed(reviewed.removalReceipt)).rejects.toThrow(
        'Workspace changed after confirmation'
      )
      expect(await readFile(join(checkout, '.git'), 'utf8')).toContain('gitdir:')
      expect((await listWorktreesStrict(repo.path)).some(({ path }) => path === checkout)).toBe(
        true
      )
      expect(await git(['branch', '--show-current'], checkout)).toBe('cleanup')
    }
  )
})
