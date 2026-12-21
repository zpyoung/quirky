import type { BrowserWindow } from 'electron'
import { ipcMain } from 'electron'
import type { Store } from '../../persistence'
import {
  getRepoExecutionHostId,
  normalizeExecutionHostId,
  parseExecutionHostId
} from '../../../shared/execution-host'
import type { QuirkyRuntimeService } from '../../runtime/quirky-runtime'
import { invalidateAuthorizedRootsCache } from '../registered-worktree-roots-cache'
import { notifyReposChanged } from './repos-changed-notification'
import { scheduleCurrentWorktreeBaseDirectoryWatcherSync } from '../worktree-base-directory-watcher'
import {
  assertWslMoveProjectWritable,
  isWslMoveSourceHost
} from '../../persistence/moving-wsl-projects/wsl-move-scope-guard'
import { withLedgerErrorCode } from './ledger-removal-guard'

export function registerRepoCatalogHandlers(
  mainWindow: BrowserWindow,
  store: Store,
  runtime: Pick<QuirkyRuntimeService, 'removeProject'>
): void {
  ipcMain.handle(
    'repos:reorderForHost',
    (
      _event,
      args: { orderedIds: string[]; hostId: string }
    ): { status: 'applied' | 'rejected' } => {
      const hostId = normalizeExecutionHostId(args?.hostId)
      if (!hostId) {
        return { status: 'rejected' }
      }
      const ids = Array.isArray(args?.orderedIds) ? args.orderedIds : []
      const applied = store.reorderReposForHost(ids, hostId)
      if (applied) {
        notifyReposChanged(mainWindow)
        return { status: 'applied' }
      }
      return { status: 'rejected' }
    }
  )

  // Why: forget a project on one execution host without disturbing the same repo id on other hosts (SSH-workspace forget flow).
  ipcMain.handle(
    'repos:removeForHost',
    async (
      _event,
      args: {
        repoId: string
        hostId: string
        expectedLedgers?: { ledgerId: string; revision: number }[]
      }
    ) => {
      const hostId = normalizeExecutionHostId(args.hostId)
      if (!hostId) {
        throw new Error(`Invalid host ID: ${args.hostId}`)
      }
      if (isWslMoveSourceHost(hostId)) {
        assertWslMoveProjectWritable(store, { repoId: args.repoId })
      }
      const row = store
        .getRepos()
        .find((repo) => repo.id === args.repoId && getRepoExecutionHostId(repo) === hostId)
      // Why the runtime's removal: this process runs the project's local and SSH sessions, and only
      // the host's own sweep stops the ones no renderer lists. A paired server's row is residue.
      if (row && parseExecutionHostId(hostId)?.kind !== 'runtime') {
        // It notifies the renderer and paired clients itself.
        const { expectedLedgers } = args
        await withLedgerErrorCode(() =>
          expectedLedgers
            ? runtime.removeProject(row, { expectedLedgers })
            : runtime.removeProject(row)
        )
        scheduleCurrentWorktreeBaseDirectoryWatcherSync()
        return
      }
      store.removeProjectForHost({ id: args.repoId, executionHostId: hostId })
      invalidateAuthorizedRootsCache()
      notifyReposChanged(mainWindow)
    }
  )
}
