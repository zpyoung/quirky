import { isSafeGitRefName } from '../../shared/git-status-upstream-ref'
import type { RemoteTrackingBase } from '../runtime/runtime-remote-fetch-controller'
import { gitExecFileAsync } from './runner'
import { foldGitRefNameCase } from './repo-branch-conflict'
import { listWorktreesStrict } from './worktree-listing'
import type { LocalGitExecOptions } from './repo-default-base-ref'

export async function resolveWorktreeBranchReuse(
  repoPath: string,
  branch: string | undefined,
  remote: RemoteTrackingBase | null | undefined,
  options: LocalGitExecOptions = {}
): Promise<{ branch: string; checkoutExisting: boolean }> {
  const ref = `refs/heads/${branch ?? ''}`
  if (!branch || branch.startsWith('-') || !isSafeGitRefName(ref)) {
    throw new Error('Select a valid branch to reuse.')
  }
  const { stdout } = await gitExecFileAsync(
    ['for-each-ref', '--format=%(refname)', 'refs/heads/'],
    {
      cwd: repoPath,
      ...options
    }
  )
  const folded = foldGitRefNameCase(ref)
  const refs = stdout.split(/\r?\n/)
  const exists = refs.includes(ref)
  if (!exists && refs.some((other) => foldGitRefNameCase(other) === folded)) {
    throw new Error(`Select the exact stored spelling of branch "${branch}".`)
  }
  if (exists) {
    const rows = await listWorktreesStrict(repoPath, { ...options, skipSparseDetection: true })
    const busy = rows.find((row) => foldGitRefNameCase(row.branch) === folded)
    if (busy) {
      throw new Error(
        `Branch "${branch}" is already checked out at "${busy.path}". Open that workspace or create a new branch.`
      )
    }
  } else if (
    !remote ||
    remote.branch !== branch ||
    !remote.ref.startsWith('refs/remotes/') ||
    !isSafeGitRefName(remote.ref)
  ) {
    throw new Error(`Could not find the selected branch "${branch}" to reuse.`)
  }
  return { branch, checkoutExisting: exists }
}
