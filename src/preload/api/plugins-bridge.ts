import { listenForPanelChecks } from './plugin-panel-preflight'
import { ipcRenderer } from 'electron'
import type {
  PluginPanelActionOutcome,
  PluginPanelEntry
} from '../../shared/plugins/plugin-panel-bridge'
import type { PluginConsentRequest } from '../../shared/plugins/plugin-consent-request'
import type { PluginChangeEvent } from '../../shared/plugins/plugin-change-event'
import type { CitedDiffTarget } from '../../shared/plugins/source-citations'
import type { PluginPanelPush } from '../../shared/plugins/plugin-panel-push'
import type {
  PluginHostInstallResult,
  PluginHostInstallSource,
  PluginHostListEntry,
  PluginHostLogLine,
  PreloadApi
} from '../api-types'
import type { CaptureWindowTarget } from '../../shared/plugins/capture-draft'
import type { LoopDraftWindowTarget } from '../../shared/plugins/loop-draft-window-target'
import type { ProjectActivityWindowTarget } from '../../shared/plugins/project-activity'
import type { PluginHostService } from './plugin-host-api'

export const pluginsApi = {
  list: (): Promise<PluginHostListEntry[]> => ipcRenderer.invoke('plugins:list'),
  listLanguagePacks: () => ipcRenderer.invoke('plugins:listLanguagePacks'),
  consent: (args: PluginConsentRequest): Promise<PluginHostListEntry[]> =>
    ipcRenderer.invoke('plugins:consent', args),
  approvals: () => ipcRenderer.invoke('plugins:approvals'),
  decideApproval: (decision) => ipcRenderer.invoke('plugins:decideApproval', decision),
  runningAgentChats: (target) => ipcRenderer.invoke('plugins:runningAgentChats', target),
  chatViews: () => ipcRenderer.invoke('plugins:chatViews'),
  chatViewsInRecovery: () => ipcRenderer.invoke('plugins:chatViewsInRecovery'),
  onChatViewsChanged: (callback): (() => void) => {
    const listener = (): void => callback()
    ipcRenderer.on('plugins:chatViewsChanged', listener)
    return () => {
      ipcRenderer.removeListener('plugins:chatViewsChanged', listener)
    }
  },
  setMountedChatViews: (mounted) => ipcRenderer.invoke('plugins:setMountedChatViews', mounted),
  turnOnChatView: (viewKey) => ipcRenderer.invoke('plugins:turnOnChatView', viewKey),
  setEnabled: (args) => ipcRenderer.invoke('plugins:setEnabled', args),
  readPanelEntry: (args: {
    pluginKey: string
    panelId: string
  }): Promise<PluginPanelEntry | null> => {
    listenForPanelChecks()
    return ipcRenderer.invoke('plugins:readPanelEntry', args)
  },
  invokeCommand: (args: { pluginKey: string; commandId: string; args?: unknown }) =>
    ipcRenderer.invoke('plugins:invokeCommand', args),
  panelAction: (args: {
    sessionToken: string
    action: string
    params?: unknown
  }): Promise<PluginPanelActionOutcome> => ipcRenderer.invoke('plugins:panelAction', args),
  install: (source: PluginHostInstallSource): Promise<PluginHostInstallResult> =>
    ipcRenderer.invoke('plugins:install', source),
  listMarketplaces: () => ipcRenderer.invoke('plugins:listMarketplaces'),
  addMarketplace: (source) => ipcRenderer.invoke('plugins:addMarketplace', source),
  removeMarketplace: (args) => ipcRenderer.invoke('plugins:removeMarketplace', args),
  refreshMarketplaces: (args = {}) => ipcRenderer.invoke('plugins:refreshMarketplaces', args),
  listMarketplacePlugins: () => ipcRenderer.invoke('plugins:listMarketplacePlugins'),
  previewMarketplacePlugin: (args) => ipcRenderer.invoke('plugins:previewMarketplacePlugin', args),
  installMarketplacePlugin: (preview) =>
    ipcRenderer.invoke('plugins:installMarketplacePlugin', preview),
  previewMarketplaceUpdate: (args) => ipcRenderer.invoke('plugins:previewMarketplaceUpdate', args),
  rollbackMarketplacePlugin: (args) =>
    ipcRenderer.invoke('plugins:rollbackMarketplacePlugin', args),
  remove: (args) => ipcRenderer.invoke('plugins:remove', args),
  listProjectChoices: () => ipcRenderer.invoke('plugins:listProjectChoices'),
  grantProjects: (args) => ipcRenderer.invoke('plugins:grantProjects', args),
  getLogs: (args: { pluginKey: string }): Promise<PluginHostLogLine[]> =>
    ipcRenderer.invoke('plugins:getLogs', args),
  manage: (input) => ipcRenderer.invoke('plugins:manage', input),
  refresh: (): Promise<PluginHostListEntry[]> => ipcRenderer.invoke('plugins:refresh'),
  openLink: (sessionToken: string, href: string) =>
    ipcRenderer.invoke('plugins:panelAction', {
      sessionToken,
      action: 'shell.openExternal',
      params: { url: href }
    }),
  restartService: (pluginKey: string, serviceId: string) =>
    ipcRenderer.invoke('plugins:restartService', { pluginKey, serviceId }),
  setSecret: (pluginKey: string, name: string, value: string) =>
    ipcRenderer.invoke('plugins:setSecret', { pluginKey, name, value }),
  onPanelPush: (callback): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, push: PluginPanelPush): void =>
      callback(push)
    ipcRenderer.on('plugins:panelPush', listener)
    return () => {
      ipcRenderer.removeListener('plugins:panelPush', listener)
    }
  },
  onOpenPanel: (callback): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      event: { pluginKey: string; panelId: string }
    ): void => callback(event)
    ipcRenderer.on('plugins:openPanel', listener)
    return () => {
      ipcRenderer.removeListener('plugins:openPanel', listener)
    }
  },
  onRevealFolder: (callback): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      event: { worktreeId: string; path: string }
    ): void => callback(event)
    ipcRenderer.on('plugins:revealFolder', listener)
    return () => {
      ipcRenderer.removeListener('plugins:revealFolder', listener)
    }
  },
  offerCapture: (args) => ipcRenderer.invoke('plugins:offerCapture', args),
  offerPanelCapture: (args) => ipcRenderer.invoke('plugins:offerPanelCapture', args),
  openPanelAgentSession: (args) => ipcRenderer.invoke('plugins:openPanelAgentSession', args),
  discardCapture: (captureId: string) => ipcRenderer.invoke('plugins:discardCapture', captureId),
  onOpenCaptureSource: (callback): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, target: CaptureWindowTarget): void =>
      callback(target)
    ipcRenderer.on('plugins:openCaptureSource', listener)
    return () => {
      ipcRenderer.removeListener('plugins:openCaptureSource', listener)
    }
  },
  onOpenProjectActivity: (callback): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      target: ProjectActivityWindowTarget
    ): void => callback(target)
    ipcRenderer.on('plugins:openProjectActivity', listener)
    return () => {
      ipcRenderer.removeListener('plugins:openProjectActivity', listener)
    }
  },
  onOpenLoopDraft: (callback): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, target: LoopDraftWindowTarget): void =>
      callback(target)
    ipcRenderer.on('plugins:openLoopDraft', listener)
    return () => {
      ipcRenderer.removeListener('plugins:openLoopDraft', listener)
    }
  },
  onOpenCitedDiff: (callback): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, target: CitedDiffTarget): void =>
      callback(target)
    ipcRenderer.on('plugins:openCitedDiff', listener)
    return () => {
      ipcRenderer.removeListener('plugins:openCitedDiff', listener)
    }
  },
  onServicesChanged: (callback): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      event: { pluginKey: string; services: PluginHostService[] }
    ): void => callback(event)
    ipcRenderer.on('plugins:servicesChanged', listener)
    return () => {
      ipcRenderer.removeListener('plugins:servicesChanged', listener)
    }
  },
  onChanged: (callback): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, change: PluginChangeEvent): void =>
      callback(change)
    ipcRenderer.on('plugins:changed', listener)
    return () => {
      ipcRenderer.removeListener('plugins:changed', listener)
    }
  }
} satisfies PreloadApi['plugins']
