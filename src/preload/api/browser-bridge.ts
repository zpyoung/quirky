import { ipcRenderer } from 'electron'
import { BROWSER_EXTENSIONS_CHANNEL } from '../../shared/browser-extensions'
import { BROWSER_EXTENSION_CONTEXT_MENU_CLICK_CHANNEL } from '../../shared/browser-guest-events'
import {
  BROWSER_EXTENSION_ACTIONS_CHANGED_CHANNEL,
  BROWSER_EXTENSION_POPUP_CHANNEL,
  BROWSER_EXTENSION_SURFACE_CHANNEL,
  BROWSER_EXTENSION_SURFACE_CLOSED_CHANNEL,
  type BrowserExtensionPopupRequest
} from '../../shared/browser-extension-surfaces'
import { browserGuestRegistrationAndDownloadsApi } from './browser-bridge-guest-registration-and-downloads'
import { browserPageInteractionAndSessionsApi } from './browser-bridge-page-interaction-and-sessions'
import type { PreloadApi } from '../api-types'

export const browserApi = {
  extensions: (request) => ipcRenderer.invoke(BROWSER_EXTENSIONS_CHANNEL, request),
  extensionSurfaces: (request) => ipcRenderer.invoke(BROWSER_EXTENSION_SURFACE_CHANNEL, request),
  onExtensionSurfaceClosed: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, token: string): void => callback(token)
    ipcRenderer.on(BROWSER_EXTENSION_SURFACE_CLOSED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(BROWSER_EXTENSION_SURFACE_CLOSED_CHANNEL, listener)
  },
  selectExtensionContextMenuItem: (click) =>
    ipcRenderer.invoke(BROWSER_EXTENSION_CONTEXT_MENU_CLICK_CHANNEL, click),
  onExtensionPopupRequested: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      popup: BrowserExtensionPopupRequest
    ): void => callback(popup)
    ipcRenderer.on(BROWSER_EXTENSION_POPUP_CHANNEL, listener)
    return () => ipcRenderer.removeListener(BROWSER_EXTENSION_POPUP_CHANNEL, listener)
  },
  onExtensionActionsChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, pageId: string): void => callback(pageId)
    ipcRenderer.on(BROWSER_EXTENSION_ACTIONS_CHANGED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(BROWSER_EXTENSION_ACTIONS_CHANGED_CHANNEL, listener)
  },
  ...browserGuestRegistrationAndDownloadsApi,
  ...browserPageInteractionAndSessionsApi
} satisfies PreloadApi['browser']
