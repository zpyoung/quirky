import type { BrowserDevToolsDockBounds } from '../../shared/browser-devtools-dock'
import { ipcRenderer } from 'electron'
import {
  BROWSER_PASSKEY_FALLBACK_CHANGED_CHANNEL,
  type BrowserPasskeyFallback
} from '../../shared/browser-passkey-request'
import type { BrowserViewportOverride } from '../../shared/browser-workspace-types'
import type {
  BrowserPageSiteDisplay,
  BrowserSiteColorScheme
} from '../../shared/browser-site-display'
import type { BrowserPageZoomDirection } from '../../shared/browser-page-zoom'
import type {
  BrowserWebAuthnAccountRequest,
  BrowserWebAuthnAccountResponse
} from '../../shared/browser-webauthn-account'
import type {
  BrowserLocalPagePrompt,
  BrowserPagePromptResponse,
  BrowserPagePromptResult
} from '../../shared/browser-page-prompt'
import {
  BROWSER_CLIENT_GUEST_READY_CHANNEL,
  type BrowserClientGuestWakeRequest,
  type BrowserGuestIdleDiscardRequest,
  type BrowserGuestVisibilityReport
} from '../../shared/browser-guest-discard-protection'
import {
  BROWSER_EXTENSION_TAB_LAYOUT_CHANNEL,
  BROWSER_EXTENSION_TAB_MUTATION_ADMIT_CHANNEL,
  BROWSER_EXTENSION_TAB_MUTATION_CHANNEL,
  BROWSER_EXTENSION_TAB_MUTATION_REPLY_CHANNEL,
  type BrowserExtensionTabLayout,
  type BrowserExtensionTabMutation,
  type BrowserExtensionTabMutationReply
} from '../../shared/browser-extension-tab-layout'
import { readBrowserClientHostIdArgument } from '../../shared/browser-client-host-id-argument'
import { browserClientPageRendererRequests } from '../preload-runtime-support'
import type { PreloadApi } from '../api-types'

export const browserGuestRegistrationAndDownloadsApi = {
  onClientPageRendererRequest: browserClientPageRendererRequests.subscribe,
  readClientHostId: (): string | null => readBrowserClientHostIdArgument(process.argv),
  registerGuest: (args: {
    browserPageId: string
    workspaceId: string
    worktreeId: string
    sessionProfileId?: string | null
    webContentsId: number
  }): Promise<boolean> => ipcRenderer.invoke('browser:registerGuest', args),
  isGuestRegistered: (args: { browserPageId: string; webContentsId: number }): Promise<boolean> =>
    ipcRenderer.invoke('browser:isGuestRegistered', args),
  repairGuestRegistration: (args: {
    browserPageId: string
    workspaceId: string
    worktreeId: string
    sessionProfileId?: string | null
    webContentsId: number
  }): Promise<boolean> => ipcRenderer.invoke('browser:repairGuestRegistration', args),
  unregisterGuest: (args: { browserPageId: string }): Promise<void> =>
    ipcRenderer.invoke('browser:unregisterGuest', args),
  reportGuestVisibility: (report: BrowserGuestVisibilityReport): void =>
    ipcRenderer.send('browser:reportGuestVisibility', report),
  onGuestIdleDiscardDue: (
    callback: (request: BrowserGuestIdleDiscardRequest) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      request: BrowserGuestIdleDiscardRequest
    ): void => callback(request)
    ipcRenderer.on('browser:guestIdleDiscardDue', listener)
    return () => ipcRenderer.removeListener('browser:guestIdleDiscardDue', listener)
  },
  refuseGuestIdleDiscard: (request: BrowserGuestIdleDiscardRequest): void =>
    ipcRenderer.send('browser:refuseGuestIdleDiscard', request),
  discardClientGuest: (
    environmentId: string,
    request: BrowserGuestIdleDiscardRequest
  ): Promise<boolean> => ipcRenderer.invoke('browser:discardClientGuest', environmentId, request),
  wakeClientGuest: (request: BrowserClientGuestWakeRequest): Promise<boolean> =>
    ipcRenderer.invoke('browser:wakeClientGuest', request),
  onClientGuestReady: (callback: (browserPageId: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, browserPageId: string): void =>
      callback(browserPageId)
    ipcRenderer.on(BROWSER_CLIENT_GUEST_READY_CHANNEL, listener)
    return () => ipcRenderer.removeListener(BROWSER_CLIENT_GUEST_READY_CHANNEL, listener)
  },
  reportExtensionTabLayout: (layout: BrowserExtensionTabLayout): void =>
    ipcRenderer.send(BROWSER_EXTENSION_TAB_LAYOUT_CHANNEL, layout),
  onExtensionTabMutation: (
    callback: (request: BrowserExtensionTabMutation) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      request: BrowserExtensionTabMutation
    ): void => callback(request)
    ipcRenderer.on(BROWSER_EXTENSION_TAB_MUTATION_CHANNEL, listener)
    return () => ipcRenderer.removeListener(BROWSER_EXTENSION_TAB_MUTATION_CHANNEL, listener)
  },
  admitExtensionTabMutation: (requestId: string): Promise<boolean> =>
    ipcRenderer.invoke(BROWSER_EXTENSION_TAB_MUTATION_ADMIT_CHANNEL, requestId),
  replyExtensionTabMutation: (reply: BrowserExtensionTabMutationReply): void =>
    ipcRenderer.send(BROWSER_EXTENSION_TAB_MUTATION_REPLY_CHANNEL, reply),
  onWebAuthnAccountRequest: (
    callback: (request: BrowserWebAuthnAccountRequest) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      request: BrowserWebAuthnAccountRequest
    ): void => callback(request)
    ipcRenderer.on('browser:webauthn-account-requested', listener)
    return () => ipcRenderer.removeListener('browser:webauthn-account-requested', listener)
  },
  onWebAuthnAccountRequestClosed: (
    callback: (event: { requestId: string }) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { requestId: string }): void =>
      callback(data)
    ipcRenderer.on('browser:webauthn-account-request-closed', listener)
    return () => ipcRenderer.removeListener('browser:webauthn-account-request-closed', listener)
  },
  respondWebAuthnAccount: (response: BrowserWebAuthnAccountResponse): Promise<boolean> =>
    ipcRenderer.invoke('browser:respondWebAuthnAccount', response),
  onPagePromptRequest: (callback: (request: BrowserLocalPagePrompt) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, request: BrowserLocalPagePrompt): void =>
      callback(request)
    ipcRenderer.on('browser:page-prompt-requested', listener)
    return () => ipcRenderer.removeListener('browser:page-prompt-requested', listener)
  },
  onPagePromptClosed: (callback: (event: { requestId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { requestId: string }): void =>
      callback(data)
    ipcRenderer.on('browser:page-prompt-closed', listener)
    return () => ipcRenderer.removeListener('browser:page-prompt-closed', listener)
  },
  respondPagePrompt: (response: BrowserPagePromptResponse): Promise<BrowserPagePromptResult> =>
    ipcRenderer.invoke('browser:respondPagePrompt', response),
  getPasskeyFallback: (browserPageId: string): Promise<BrowserPasskeyFallback | null> =>
    ipcRenderer.invoke('browser:getPasskeyFallback', browserPageId),
  cancelPasskeyFallback: (browserPageId: string, requestId: string): Promise<boolean> =>
    ipcRenderer.invoke('browser:cancelPasskeyFallback', browserPageId, requestId),
  onPasskeyFallbackChanged: (callback: (browserPageId: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, pageId: string): void => callback(pageId)
    ipcRenderer.on(BROWSER_PASSKEY_FALLBACK_CHANGED_CHANNEL, listener)
    return () => ipcRenderer.removeListener(BROWSER_PASSKEY_FALLBACK_CHANGED_CHANNEL, listener)
  },
  confirmStreamedExternalAppLink: (
    requestId: string,
    url: string,
    origin: string | null
  ): Promise<string | null> =>
    ipcRenderer.invoke('browser:confirmStreamedExternalAppLink', requestId, url, origin),
  cancelStreamedExternalAppConfirmation: (requestId: string): Promise<void> =>
    ipcRenderer.invoke('browser:cancelStreamedExternalAppConfirmation', requestId),
  openStreamedExternalAppLink: (approvalToken: string): Promise<boolean> =>
    ipcRenderer.invoke('browser:openStreamedExternalAppLink', approvalToken),
  openDevTools: (args: {
    browserPageId: string
    inspectAt?: { x: number; y: number }
    detach?: boolean
  }): Promise<boolean> => ipcRenderer.invoke('browser:openDevTools', args),
  closeDevTools: (args: { browserPageId: string }): Promise<void> =>
    ipcRenderer.invoke('browser:closeDevTools', args),
  setDevToolsDockBounds: (args: {
    browserPageId: string
    bounds: BrowserDevToolsDockBounds | null
    snapshot?: boolean
  }): Promise<string | null> => ipcRenderer.invoke('browser:setDevToolsDockBounds', args),
  onDevToolsDockChanged: (
    callback: (event: { browserPageId: string; docked: boolean }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { browserPageId: string; docked: boolean }
    ): void => callback(data)
    ipcRenderer.on('browser:devToolsDockChanged', listener)
    return () => ipcRenderer.removeListener('browser:devToolsDockChanged', listener)
  },
  addWordToDictionary: (args: { browserPageId: string; word: string }): Promise<boolean> =>
    ipcRenderer.invoke('browser:addWordToDictionary', args),
  copyImageAt: (args: {
    browserPageId: string
    point: { x: number; y: number }
  }): Promise<boolean> => ipcRenderer.invoke('browser:copyImageAt', args),
  insertDictationText: (args: { browserPageId: string; text: string }): Promise<boolean> =>
    ipcRenderer.invoke('browser:insertDictationText', args),
  setViewportOverride: (args: {
    browserPageId: string
    override: BrowserViewportOverride | null
  }): Promise<boolean> => ipcRenderer.invoke('browser:setViewportOverride', args),
  setPageAudioMuted: (args: { browserPageId: string; muted: boolean }): Promise<boolean> =>
    ipcRenderer.invoke('browser:setPageAudioMuted', args),
  getPageSiteDisplay: (args: { browserPageId: string }): Promise<BrowserPageSiteDisplay | null> =>
    ipcRenderer.invoke('browser:getPageSiteDisplay', args),
  zoomPage: (args: {
    browserPageId: string
    direction: BrowserPageZoomDirection
  }): Promise<BrowserPageSiteDisplay | null> => ipcRenderer.invoke('browser:zoomPage', args),
  setPageSiteColorScheme: (args: {
    browserPageId: string
    colorScheme: BrowserSiteColorScheme | null
  }): Promise<BrowserPageSiteDisplay | null> =>
    ipcRenderer.invoke('browser:setPageSiteColorScheme', args),
  reportViewportScrollState: (args: {
    browserPageId: string
    state: {
      scrollLeft: number
      scrollTop: number
      maxScrollLeft: number
      maxScrollTop: number
    }
  }): void => ipcRenderer.send('browser:reportViewportScrollState', args),
  setAnnotationViewportBridge: (args): Promise<boolean> =>
    ipcRenderer.invoke('browser:setAnnotationViewportBridge', args),
  publishClientPageMetadata: (args) =>
    ipcRenderer.invoke('browser:publishClientPageMetadata', args),
  onGuestLoadFailed: (
    callback: (args: {
      browserPageId: string
      loadError: { code: number; description: string; validatedUrl: string }
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        browserPageId: string
        loadError: { code: number; description: string; validatedUrl: string }
      }
    ) => callback(data)
    ipcRenderer.on('browser:guest-load-failed', listener)
    return () => ipcRenderer.removeListener('browser:guest-load-failed', listener)
  },
  onLoadStall: (callback): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: Parameters<typeof callback>[0]
    ): void => callback(data)
    ipcRenderer.on('browser:load-stall', listener)
    return () => ipcRenderer.removeListener('browser:load-stall', listener)
  },
  onCertificateFailureChanged: (callback): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: Parameters<typeof callback>[0]
    ): void => callback(data)
    ipcRenderer.on('browser:certificate-failure-changed', listener)
    return () => ipcRenderer.removeListener('browser:certificate-failure-changed', listener)
  },
  onAudioStateChanged: (callback): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: Parameters<typeof callback>[0]
    ): void => callback(data)
    ipcRenderer.on('browser:audio-state-changed', listener)
    return () => ipcRenderer.removeListener('browser:audio-state-changed', listener)
  },
  proceedCertificate: (args) => ipcRenderer.invoke('browser:proceedCertificate', args),
  onPermissionDenied: (
    callback: (event: { browserPageId: string; permission: string; origin: string }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { browserPageId: string; permission: string; origin: string }
    ) => callback(data)
    ipcRenderer.on('browser:permission-denied', listener)
    return () => ipcRenderer.removeListener('browser:permission-denied', listener)
  },
  onPopup: (
    callback: (event: {
      browserPageId: string
      origin: string
      action: 'opened-in-quirky' | 'opened-external' | 'blocked'
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        browserPageId: string
        origin: string
        action: 'opened-in-quirky' | 'opened-external' | 'blocked'
      }
    ) => callback(data)
    ipcRenderer.on('browser:popup', listener)
    return () => ipcRenderer.removeListener('browser:popup', listener)
  },
  onDownloadRequested: (
    callback: (event: {
      browserPageId: string
      downloadId: string
      origin: string
      filename: string
      totalBytes: number | null
      mimeType: string | null
      savePath: string
      status: 'downloading'
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        browserPageId: string
        downloadId: string
        origin: string
        filename: string
        totalBytes: number | null
        mimeType: string | null
        savePath: string
        status: 'downloading'
      }
    ) => callback(data)
    ipcRenderer.on('browser:download-requested', listener)
    return () => ipcRenderer.removeListener('browser:download-requested', listener)
  },
  onDownloadProgress: (
    callback: (event: {
      browserPageId?: string
      downloadId: string
      receivedBytes: number
      totalBytes: number | null
      state: 'progressing' | 'interrupted' | null
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        browserPageId?: string
        downloadId: string
        receivedBytes: number
        totalBytes: number | null
        state: 'progressing' | 'interrupted' | null
      }
    ) => callback(data)
    ipcRenderer.on('browser:download-progress', listener)
    return () => ipcRenderer.removeListener('browser:download-progress', listener)
  },
  onDownloadFinished: (
    callback: (event: {
      browserPageId?: string
      downloadId: string
      status: 'completed' | 'canceled' | 'failed'
      savePath: string | null
      remoteDestination?: { workspaceRelativePath: string; hostLabel: string }
      error: string | null
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: {
        browserPageId?: string
        downloadId: string
        status: 'completed' | 'canceled' | 'failed'
        savePath: string | null
        remoteDestination?: { workspaceRelativePath: string; hostLabel: string }
        error: string | null
      }
    ) => callback(data)
    ipcRenderer.on('browser:download-finished', listener)
    return () => ipcRenderer.removeListener('browser:download-finished', listener)
  }
} satisfies Partial<PreloadApi['browser']>
