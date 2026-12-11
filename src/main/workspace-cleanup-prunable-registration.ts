import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { Repo } from '../shared/repo-types'
import type { GitWorktreeInfo } from '../shared/worktree/types'
import { readGitAdminFile } from '../shared/git-common-directory'
import { findLinkedWorktreeGitDirectory } from '../shared/git-worktree-admin'
import { getExternalVolumeRoot } from './ipc/external-volume-mounts'
import { isFullGitObjectId } from './git/commit-object-ref'
import { offlineGitEnv } from './git/command-runner/git-process-env'
import { gitExecFileAsync } from './git/runner'
import { getErrorCode } from './git/worktree-operation-options'
import {
  stageAndDisposeLinkedWorktreeAdminDir,
  verifyRegistrationRemovedFromGit
} from './git/missing-worktree-registration-removal'
import { directoryIdentity } from './worktree-checkout-identity'

async function missingCheckoutParent(path: string): Promise<string | undefined> {
  try {
    await lstat(path)
    return undefined
  } catch (error) {
    if (getErrorCode(error) !== 'ENOENT') {
      return undefined
    }
  }
  // A missing parent, dangling link, or missing mount is not proof the checkout was removed.
  const volume = getExternalVolumeRoot(path)
  if (volume) {
    const mounted = await Promise.all([lstat(volume), lstat('/Volumes')]).then(
      ([entry, parent]) => entry.isDirectory() && entry.dev !== parent.dev,
      () => false
    )
    if (!mounted) {
      return undefined
    }
  }
  return directoryIdentity(dirname(path))
}

export async function readCleanupPrunableRegistration(
  repo: Pick<Repo, 'id' | 'path' | 'addedAt'>,
  worktree: GitWorktreeInfo,
  signal?: AbortSignal
): Promise<
  | { fingerprint: string; adminDir: string; adminIdentity: string; parentIdentity: string }
  | undefined
> {
  const { path, branch, head } = worktree
  if (
    worktree.isMainWorktree ||
    worktree.isBare ||
    worktree.locked ||
    !worktree.prunable ||
    worktree.removalError ||
    basename(path) === '.git' ||
    // Detached HEAD may keep commits alive only through this registration.
    !branch.startsWith('refs/heads/') ||
    !isFullGitObjectId(head)
  ) {
    return undefined
  }
  const parentIdentity = await missingCheckoutParent(path)
  if (!parentIdentity) {
    return undefined
  }
  const adminDir = await findLinkedWorktreeGitDirectory(repo.path, path, { signal })
  if (!adminDir) {
    return undefined
  }
  const [adminIdentity, headRef] = await Promise.all([
    directoryIdentity(adminDir),
    readGitAdminFile(join(adminDir, 'HEAD'), signal)
  ])
  if (!adminIdentity || headRef?.trim() !== `ref: ${branch}`) {
    return undefined
  }
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        repo.id,
        repo.path,
        repo.addedAt,
        path,
        branch,
        head,
        adminDir,
        adminIdentity,
        parentIdentity
      ])
    )
    .digest('hex')
  return { fingerprint, adminDir, adminIdentity, parentIdentity }
}

export async function removeCleanupPrunableRegistration(args: {
  repo: Repo
  worktree: GitWorktreeInfo
  fingerprint: string
  assertOwnerCurrent: () => void
}): Promise<void> {
  const { repo, worktree, assertOwnerCurrent } = args
  const registration = await readCleanupPrunableRegistration(repo, worktree)
  const changed = new Error('The missing workspace registration changed. Cleanup left it in place.')
  if (!registration || registration.fingerprint !== args.fingerprint) {
    throw changed
  }
  const assertMissing = async (): Promise<void> => {
    if ((await missingCheckoutParent(worktree.path)) !== registration.parentIdentity) {
      throw changed
    }
    assertOwnerCurrent()
  }
  await stageAndDisposeLinkedWorktreeAdminDir({
    repoPath: repo.path,
    worktreePath: worktree.path,
    adminDir: registration.adminDir,
    expectedAdminIdentity: registration.adminIdentity,
    options: {},
    force: false,
    verifyBeforeStage: assertMissing,
    verifyAfterStage: async () => {
      const { stdout } = await gitExecFileAsync(
        ['show-ref', '--verify', '--hash', worktree.branch],
        { cwd: repo.path, env: offlineGitEnv(), timeout: 5_000 }
      )
      if (stdout.trim() !== worktree.head) {
        throw changed
      }
      await assertMissing()
    },
    expectedHeadRef: `ref: ${worktree.branch}`
  })
  await verifyRegistrationRemovedFromGit(repo.path, worktree.path, {})
}
