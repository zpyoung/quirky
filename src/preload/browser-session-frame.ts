import type { IpcRenderer } from 'electron'

const { ipcRenderer }: { ipcRenderer: Pick<IpcRenderer, 'send'> } = require('electron')

declare const QUIRKY_BROWSER_SUBFRAME_UNLOAD: {
  exact: readonly string[]
  domains: readonly string[]
  channel: string
}

if (!process.isMainFrame) {
  const hostname = location.hostname.toLowerCase()
  const { exact, domains, channel } = QUIRKY_BROWSER_SUBFRAME_UNLOAD
  if (
    exact.includes(hostname) ||
    domains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))
  ) {
    window.addEventListener('pagehide', () => ipcRenderer.send(channel))
  }
}
