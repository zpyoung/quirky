import { execFile } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../shared/repo-types'
import { listWorktreesStrict } from './git/worktree-listing'
import { mergeWorktree } from './ipc/worktree-metadata-merge'
import { QuirkyRuntimeWithRemoveManagedWorktree } from './runtime/workspaces/workspace-removal'
import { setBeforeWorktreeRemovalHook } from './runtime/workspaces/before-worktree-removal-hook'
import { readCleanupPrunableRegistration } from './workspace-cleanup-prunable-registration'

const exec = promisify(execFile)
let root: string
let checkout: string
let repo: Repo

async function git(...args: string[]): Promise<string> {
  return (await exec('git', args, { cwd: repo.path })).stdout.trim()
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'quirky-cleanup-missing-')))
  checkout = join(root, 'checkout')
  repo = {
    id: 'repo',
    path: join(root, 'repo'),
    displayName: 'scratch',
    badgeColor: '',
    addedAt: 1
  }
  await mkdir(repo.path)
  await git('init', '-q')
  await git('config', 'user.name', 'Cleanup fixture')
  await git('config', 'user.email', 'cleanup@example.invalid')
  await git('config', 'core.hooksPath', join(root, 'no-hooks'))
  await git('config', 'commit.gpgSign', 'false')
  await git('commit', '--allow-empty', '-qm', 'fixture')
  await git('worktree', 'add', '-qb', 'cleaned', checkout)
})

afterEach(async () => {
  setBeforeWorktreeRemovalHook(null)
  await rm(root, { recursive: true, force: true })
})

async function proof() {
  const row = (await listWorktreesStrict(repo.path, { skipSparseDetection: true })).find(
    (candidate) => candidate.path === checkout
  )
  if (!row) {
    throw new Error('Scratch checkout registration is absent')
  }
  return readCleanupPrunableRegistration(repo, mergeWorktree(repo.id, row, undefined))
}

function removeRegistration(
  fingerprint: string,
  owner: Repo = repo,
  assertCleanupCurrent = () => {}
) {
  const host = {
    store: { getRepos: () => [owner], getRepo: () => owner },
    joinPendingWorktreeRemoval: () => undefined,
    invalidateResolvedWorktreeCache: () => {},
    invalidateWorktreeScanCacheForRepo: () => {},
    notifyWorktreesChanged: () => {}
  }
  // SAFETY: Exercise the runtime admission and removal method with inert publication ports.
  return QuirkyRuntimeWithRemoveManagedWorktree.prototype.removeManagedWorktree.call(
    host as unknown as QuirkyRuntimeWithRemoveManagedWorktree,
    `id:${repo.id}::${checkout}`,
    {
      hostId: 'local',
      automaticCleanup: true,
      prunableRegistration: fingerprint,
      assertCleanupCurrent
    }
  )
}

it('unregisters exactly the approved missing worktree without invoking exports or removing branches', async () => {
  const sibling = join(root, 'sibling')
  await git('worktree', 'add', '-qb', 'sibling', sibling)
  await writeFile(join(sibling, 'export.txt'), 'keep this live workspace')
  const exportHook = vi.fn(async () => {})
  setBeforeWorktreeRemovalHook(exportHook)
  await rm(checkout, { recursive: true })
  const registration = await proof()
  expect(registration).toBeDefined()

  await expect(removeRegistration(registration!.fingerprint)).resolves.toMatchObject({
    branchDeleted: false
  })
  const listed = await git('worktree', 'list', '--porcelain')
  expect(listed).not.toContain(`worktree ${checkout}`)
  expect(listed).toContain(`worktree ${sibling}`)
  expect(await git('rev-parse', 'refs/heads/cleaned')).toMatch(/^[a-f0-9]{40,64}$/)
  await expect(lstat(checkout)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(join(sibling, 'export.txt'), 'utf8')).resolves.toBe(
    'keep this live workspace'
  )
  expect(exportHook).not.toHaveBeenCalled()
})

it('distinguishes a moved checkout from a missing registration and refuses a replacement or new owner', async () => {
  const original = join(root, 'moved')
  await git('worktree', 'move', checkout, original)
  const listed = await git('worktree', 'list', '--porcelain')
  expect(listed).not.toContain(`worktree ${checkout}`)
  expect(listed).toContain(`worktree ${original}`)
  await git('worktree', 'move', original, checkout)
  await rm(checkout, { recursive: true })
  const registration = await proof()
  expect(registration).toBeDefined()
  await expect(
    removeRegistration(registration!.fingerprint, { ...repo, addedAt: 2 })
  ).rejects.toThrow('changed')
  await expect(
    removeRegistration(registration!.fingerprint, { ...repo, executionHostId: 'ssh:other' })
  ).rejects.toThrow('owner')

  await mkdir(checkout)
  await writeFile(join(checkout, 'replacement.txt'), 'keep the replacement')
  await expect(proof()).resolves.toBeUndefined()
  await expect(removeRegistration(registration!.fingerprint)).rejects.toThrow('changed')
  await expect(readFile(join(checkout, 'replacement.txt'), 'utf8')).resolves.toBe(
    'keep the replacement'
  )
  expect(await git('worktree', 'list', '--porcelain')).toContain(`worktree ${checkout}`)
})

it('leaves a locked or detached registration and rolls back if the cleanup approval changes after staging', async () => {
  await git('worktree', 'lock', checkout)
  await rm(checkout, { recursive: true })
  await expect(proof()).resolves.toBeUndefined()
  await git('worktree', 'unlock', checkout)
  const registration = await proof()
  expect(registration).toBeDefined()
  const assertCurrent = vi.fn(() => {
    if (assertCurrent.mock.calls.length === 3) {
      throw new Error('Rules changed during cleanup')
    }
  })
  await expect(removeRegistration(registration!.fingerprint, repo, assertCurrent)).rejects.toThrow(
    'Rules changed during cleanup'
  )
  expect(await git('worktree', 'list', '--porcelain')).toContain(`worktree ${checkout}`)
  await writeFile(join(registration!.adminDir, 'HEAD'), `${await git('rev-parse', 'HEAD')}\n`)
  await expect(proof()).resolves.toBeUndefined()
})
