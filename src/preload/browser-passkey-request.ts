import type { ContextBridge, IpcRenderer } from 'electron'
import {
  installBrowserPasskeyRequestWatch,
  PRELOAD_BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL,
  PRELOAD_BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL
} from './browser-passkey-request-watch'

// A session preload: it runs in every frame of every browser page, popup and serve window.
const electron: {
  contextBridge: ContextBridge
  ipcRenderer: Pick<IpcRenderer, 'send' | 'on'>
} = require('electron')
const { contextBridge, ipcRenderer } = electron

const cancel: unknown = contextBridge.executeInMainWorld({
  func: installBrowserPasskeyRequestWatch,
  args: [
    (pending: boolean) => ipcRenderer.send(PRELOAD_BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL, pending)
  ]
})
ipcRenderer.on(PRELOAD_BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL, () => {
  if (typeof cancel === 'function') {
    cancel()
  }
})
