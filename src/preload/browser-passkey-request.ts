import type { ContextBridge, IpcRenderer } from 'electron'
import {
  installBrowserPasskeyRequestWatch,
  PRELOAD_BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL,
  PRELOAD_BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL
} from './browser-passkey-request-watch'

// Sandboxed preloads cannot load chunks shared with main.
const BROWSER_AGENT_LEAD_CHANNEL = 'browser:agentLead'
const BROWSER_AGENT_LEAD_QUERY_CHANNEL = 'browser:agentLeadQuery'
const BROWSER_PRINTS_HERE_CHANNEL = 'browser:printsHere'
const BROWSER_PRINT_REFUSED_CHANNEL = 'browser:printRefused'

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

let agentLed: boolean | null = null
ipcRenderer.on(BROWSER_AGENT_LEAD_CHANNEL, (_event, led: unknown) => {
  agentLed = led === true
})
let printsHere = false
ipcRenderer.on(BROWSER_PRINTS_HERE_CHANNEL, (_event, here: unknown) => {
  printsHere = here === true
})
ipcRenderer.send(BROWSER_AGENT_LEAD_QUERY_CHANNEL)
contextBridge.executeInMainWorld({
  func: (mayPrint: () => boolean) => {
    const print = window.print
    window.print = () => {
      if (mayPrint()) {
        print.call(window)
      }
    }
  },
  args: [
    () => {
      if (agentLed === false && printsHere) {
        return true
      }
      ipcRenderer.send(BROWSER_PRINT_REFUSED_CHANNEL)
      return false
    }
  ]
})
