import type { GitStatusEntry } from '../../../shared/git-status-types'
import { isWorktreeUndiscardableGitlink } from '../../../shared/git-submodule-discard'
import type { GitRuntimeOptions } from '../git-runtime-options'
import { gitReadOptionsForWorktree } from '../git-runtime-options'
import { gitExecFileAsync } from '../runner'

/** Plain `git restore` recurses into submodules when submodule.recurse is on, so those gitlinks stay discardable. */
export async function markRecursiveSubmoduleRestores(
  worktreePath: string,
  entries: GitStatusEntry[],
  options: GitRuntimeOptions = {}
): Promise<GitStatusEntry[]> {
  if (!entries.some(isRecursiveRestoreCandidate)) {
    return entries
  }
  if (!(await readSubmoduleRecurse(worktreePath, options))) {
    return entries
  }
  return entries.map((entry) =>
    entry.submodule && isRecursiveRestoreCandidate(entry)
      ? { ...entry, submodule: { ...entry.submodule, restoreRecurses: true } }
      : entry
  )
}

/** A moved gitlink stays undiscardable: recursive restore would check the old commit out as a detached HEAD. */
function isRecursiveRestoreCandidate(entry: GitStatusEntry): boolean {
  return isWorktreeUndiscardableGitlink(entry) && entry.submodule?.commitChanged !== true
}

async function readSubmoduleRecurse(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<boolean> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['config', '--bool', '--get', 'submodule.recurse'],
      gitReadOptionsForWorktree(worktreePath, options)
    )
    return stdout.trim() === 'true'
  } catch {
    // Unset (exit 1) or invalid config: restore will not recurse, so keep discard hidden.
    return false
  }
}
