import type { GitStatusEntry } from './git-status-types'

/** Non-recursive restore leaves a present submodule's checkout untouched, so only a deleted one can be restored. */
export function isWorktreeUndiscardableGitlink(entry: GitStatusEntry): boolean {
  return !!entry.submodule && entry.status !== 'deleted' && entry.submodule.restoreRecurses !== true
}
