import type { BrowserWindow } from 'electron'
import { ipcMain } from 'electron'
import { showSingleFlightOpenDialog } from '../single-flight-open-dialog'

export function registerRepoFolderPickerHandlers(mainWindow: BrowserWindow): void {
  ipcMain.handle('repos:pickFolder', async () => {
    const result = await showSingleFlightOpenDialog(
      {
        properties: ['openDirectory']
      },
      mainWindow
    )
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    return result.filePaths[0]
  })

  ipcMain.handle('repos:pickFolders', async () => {
    const result = await showSingleFlightOpenDialog(
      {
        properties: ['openDirectory', 'multiSelections']
      },
      mainWindow
    )
    if (result.canceled || result.filePaths.length === 0) {
      return []
    }
    return result.filePaths
  })

  // Why: generic folder picker, separate from pickFolder's add-project flow; a clone destination may not be a git repo yet.
  ipcMain.handle('repos:pickDirectory', async () => {
    const result = await showSingleFlightOpenDialog(
      {
        // Why: macOS materializes typed partial paths with directory creation on; clone/create make the final path on submit.
        properties: ['openDirectory']
      },
      mainWindow
    )
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    return result.filePaths[0]
  })
}
