import { ipcMain, shell } from 'electron'
import { join } from 'node:path'
import { LOCAL_ARTIFACT_CHANNELS } from '../../shared/local-artifacts'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'
import {
  ensureLocalArtifactDirectory,
  listLocalArtifacts,
  resolveLocalArtifact,
  trashLocalArtifacts
} from './local-artifact-directory'

function requireTrustedRenderer(event: Electron.IpcMainInvokeEvent): void {
  if (!isTrustedBrowserRenderer(event.sender) || event.senderFrame !== event.sender.mainFrame) {
    throw new Error('Untrusted local artifacts request')
  }
}

export function registerLocalArtifactsHandlers(profileDirectory: string): void {
  const root = join(profileDirectory, 'artifacts')
  let trashRunning = false

  ipcMain.handle(LOCAL_ARTIFACT_CHANNELS.list, (event) => {
    requireTrustedRenderer(event)
    return listLocalArtifacts(root)
  })
  ipcMain.handle(LOCAL_ARTIFACT_CHANNELS.openFolder, async (event) => {
    requireTrustedRenderer(event)
    await ensureLocalArtifactDirectory(root)
    const error = await shell.openPath(root)
    if (error) {
      throw new Error(error)
    }
  })
  ipcMain.handle(LOCAL_ARTIFACT_CHANNELS.reveal, async (event, ref: unknown) => {
    requireTrustedRenderer(event)
    const record = await resolveLocalArtifact(root, ref)
    if (!record) {
      throw new Error('The artifact changed or is no longer available')
    }
    shell.showItemInFolder(record.path)
  })
  ipcMain.handle(LOCAL_ARTIFACT_CHANNELS.trash, async (event, refs: unknown) => {
    requireTrustedRenderer(event)
    if (!Array.isArray(refs) || trashRunning) {
      throw new Error('Invalid or concurrent artifact delete request')
    }
    trashRunning = true
    try {
      return await trashLocalArtifacts(root, refs, (path) => shell.trashItem(path))
    } finally {
      trashRunning = false
    }
  })
}
