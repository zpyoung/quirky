import type { BrowserWindow } from 'electron'
import type { QuirkyRuntimeService } from '../../runtime/quirky-runtime'
import { wakeFolderRepoGitUpgradeWatch } from '../folder-repo-git-upgrade-wake'
import { scheduleCurrentWorktreeBaseDirectoryWatcherSync } from '../worktree-base-directory-watcher'

type RepoRemoteClientNotifier = Pick<
  QuirkyRuntimeService,
  'notifyReposChangedForRemoteClients' | 'notifyAutomationsChanged'
>

// Why: notifyReposChanged is module-level and cannot close over a handler argument (#11994).
let repoRemoteClientNotifier: RepoRemoteClientNotifier | null = null

export function setRepoRemoteClientNotifier(notifier: RepoRemoteClientNotifier): void {
  repoRemoteClientNotifier = notifier
}

export function notifyReposChanged(mainWindow: BrowserWindow | null): void {
  wakeFolderRepoGitUpgradeWatch()
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('repos:changed')
  }
  // Why: paired clients only refetch a remote catalog on this event; without it a
  // host-side delete or rename stays invisible to them indefinitely (#11994).
  broadcast('repo', () => repoRemoteClientNotifier?.notifyReposChangedForRemoteClients())
  // Why: automation owners are projected from projects, so open lists must re-read them.
  broadcast('automation', () =>
    repoRemoteClientNotifier?.notifyAutomationsChanged({ reason: 'definition' })
  )
  scheduleCurrentWorktreeBaseDirectoryWatcherSync()
}

// Why: a broadcast failure must never fail the mutation the user asked for or skip the other broadcast.
function broadcast(kind: string, send: () => void): void {
  try {
    send()
  } catch (err) {
    console.error(`[repos] failed to notify ${kind} change for a repo change`, err)
  }
}
