import { ipcMain } from 'electron'
import { diagnoseGhAuth } from '../github/auth-diagnose'
import { getAuthenticatedViewer } from '../github/client'

export function registerGitHubAccountHandlers(): void {
  ipcMain.handle('gh:viewer', () => getAuthenticatedViewer())

  ipcMain.handle('gh:diagnoseAuth', (_event, args?: { host?: string }) =>
    diagnoseGhAuth(args?.host)
  )
}
