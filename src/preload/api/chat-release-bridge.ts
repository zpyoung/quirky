import { ipcRenderer } from 'electron'
import {
  CHAT_RELEASE_CHANNELS as channels,
  type ChatReleaseApi,
  type ChatReleaseStatus
} from '../../shared/chat-plugin/chat-release-status'

export const chatReleaseApi: ChatReleaseApi = {
  getStatus: () => ipcRenderer.invoke(channels.getStatus),
  checkForUpdate: () => ipcRenderer.invoke(channels.checkForUpdate),
  installFromFile: (path) => ipcRenderer.invoke(channels.installFromFile, path),
  beginTrial: (releaseId) => ipcRenderer.invoke(channels.beginTrial, releaseId),
  confirmTrial: (releaseId) => ipcRenderer.invoke(channels.confirmTrial, releaseId),
  reportFailure: (releaseId, reason, detail) =>
    ipcRenderer.invoke(channels.reportFailure, releaseId, reason, detail),
  rollBack: () => ipcRenderer.invoke(channels.rollBack),
  recoverWindow: () => ipcRenderer.invoke(channels.recoverWindow),
  setAvatarOverride: (releaseId) => ipcRenderer.invoke(channels.setAvatarOverride, releaseId),
  onChanged: (listener) => {
    const handle = (_event: Electron.IpcRendererEvent, status: ChatReleaseStatus): void =>
      listener(status)
    ipcRenderer.on(channels.changed, handle)
    return () => ipcRenderer.removeListener(channels.changed, handle)
  }
}
