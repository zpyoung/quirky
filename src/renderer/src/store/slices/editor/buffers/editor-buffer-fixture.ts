import { useAppStore } from '@/store'
import { makeWorktree } from '../../worktrees-slice-test-fixtures'

/** Resets the app store, giving each named workspace a local worktree row at `/repo`. */
export function resetAppStoreWithWorktrees(...worktreeIds: string[]): void {
  useAppStore.setState(useAppStore.getInitialState(), true)
  if (worktreeIds.length === 0) {
    return
  }
  useAppStore.setState({
    worktreesByRepo: {
      'repo-1': worktreeIds.map((id) =>
        makeWorktree({ id, repoId: 'repo-1', path: '/repo', hostId: 'local' })
      )
    }
  })
}
