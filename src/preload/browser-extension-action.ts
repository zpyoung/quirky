import { contextBridge, ipcRenderer } from 'electron'
import { installExtensionBindings } from '../shared/browser-extension-bindings'
import {
  BROWSER_EXTENSION_ACTION_CHANNEL,
  BROWSER_EXTENSION_ACTION_CAPABILITY,
  extensionDocumentOrigin
} from '../shared/browser-extension-surfaces'

const origin = extensionDocumentOrigin(location.href)
if (process.isMainFrame && origin !== null && self.origin === origin) {
  contextBridge.exposeInMainWorld(
    BROWSER_EXTENSION_ACTION_CAPABILITY,
    (method: string, args: unknown[]): Promise<unknown> =>
      ipcRenderer.invoke(BROWSER_EXTENSION_ACTION_CHANNEL, { method, args })
  )
  contextBridge.executeInMainWorld({
    func: installExtensionBindings,
    args: [{ origin, capability: BROWSER_EXTENSION_ACTION_CAPABILITY }]
  })
}
