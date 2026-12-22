import type { BrowserWindow } from 'electron'
import { ipcMain } from 'electron'
import type { Store } from '../persistence'
import { registerRepoCatalogHandlers } from './repos/repo-catalog-handlers'
import { registerProjectGroupHandlers } from './repos/project-group-handlers'
import { registerRepoFolderPickerHandlers } from './repos/repo-folder-picker-handlers'
import { registerRepoCloneHandlers } from './repos/repo-clone-lifecycle'
import { registerRepoGitUsernameHandler } from './repos/repo-git-username-handler'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'

export function registerRepoHandlers(
  mainWindow: BrowserWindow,
  store: Store,
  runtime: QuirkyRuntimeService
): void {
  // Remove previously registered handlers so we can re-register on macOS app re-activation (new window).
  ipcMain.removeHandler('repos:removeForHost')
  ipcMain.removeHandler('repos:reorderForHost')
  ipcMain.removeHandler('projectGroups:scanNested')
  ipcMain.removeHandler('projectGroups:cancelNestedScan')
  ipcMain.removeHandler('repos:pickFolder')
  ipcMain.removeHandler('repos:pickFolders')
  ipcMain.removeHandler('repos:pickDirectory')
  ipcMain.removeHandler('repos:clone')
  ipcMain.removeHandler('repos:cloneAbort')
  ipcMain.removeHandler('repos:getGitUsername')

  registerRepoCatalogHandlers(mainWindow, store, runtime)
  registerProjectGroupHandlers()
  registerRepoFolderPickerHandlers(mainWindow)
  registerRepoCloneHandlers(mainWindow, store)
  registerRepoGitUsernameHandler(store)
}
