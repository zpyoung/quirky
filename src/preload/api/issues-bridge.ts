import { ipcRenderer } from 'electron'
import {
  ISSUES_CHANGED_IPC_CHANNEL,
  type IssuesChangedPayload
} from '../../shared/rpc-contract/issues-params'

export type IssuesApi = {
  /** Subscribes to committed Issues mutations on this window's local runtime. */
  onChanged: (callback: (payload: IssuesChangedPayload) => void) => () => void
}

export const issuesApi: IssuesApi = {
  onChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: IssuesChangedPayload): void =>
      callback(payload)
    ipcRenderer.on(ISSUES_CHANGED_IPC_CHANNEL, listener)
    return () => ipcRenderer.removeListener(ISSUES_CHANGED_IPC_CHANNEL, listener)
  }
}
