import { ipcRenderer } from 'electron'
import { BROWSER_EXTENSIONS_CHANNEL } from '../../shared/browser-extensions'
import { browserGuestRegistrationAndDownloadsApi } from './browser-bridge-guest-registration-and-downloads'
import { browserPageInteractionAndSessionsApi } from './browser-bridge-page-interaction-and-sessions'
import type { PreloadApi } from '../api-types'

export const browserApi = {
  extensions: (request) => ipcRenderer.invoke(BROWSER_EXTENSIONS_CHANNEL, request),
  ...browserGuestRegistrationAndDownloadsApi,
  ...browserPageInteractionAndSessionsApi
} satisfies PreloadApi['browser']
