import { ipcRenderer } from 'electron'
import type {
  GitHubPRRefreshCandidate,
  GitHubPRRefreshEvent,
  GitHubPRRefreshReason
} from '../../shared/github/pull-request-refresh-types'
import type { PreloadApi } from '../api-types'

export const ghApi = {
  viewer: () => ipcRenderer.invoke('gh:viewer'),
  refreshPRNow: (args: { candidate: GitHubPRRefreshCandidate }) =>
    ipcRenderer.invoke('gh:refreshPRNow', args),
  enqueuePRRefresh: (args: {
    candidate: GitHubPRRefreshCandidate
    reason: GitHubPRRefreshReason
    priority?: number
  }) => ipcRenderer.invoke('gh:enqueuePRRefresh', args),
  reportVisiblePRRefreshCandidates: (args: {
    candidates: GitHubPRRefreshCandidate[]
    generation: number
  }) => ipcRenderer.invoke('gh:reportVisiblePRRefreshCandidates', args),
  onPRRefreshEvent: (callback: (event: GitHubPRRefreshEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, event: GitHubPRRefreshEvent): void =>
      callback(event)
    ipcRenderer.on('gh:prRefreshEvent', listener)
    return () => ipcRenderer.removeListener('gh:prRefreshEvent', listener)
  },
  notifyWorkItemMutated: (args: {
    repoPath: string
    repoId?: string | null
    type: 'issue' | 'pr'
    number: number
  }): Promise<boolean> => ipcRenderer.invoke('gh:notifyWorkItemMutated', args),
  onWorkItemMutated: (
    callback: (payload: {
      repoPath: string
      repoId?: string
      type: 'issue' | 'pr'
      number: number
    }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { repoPath: string; repoId?: string; type: 'issue' | 'pr'; number: number }
    ): void => callback(payload)
    ipcRenderer.on('gh:workItemMutated', listener)
    return () => ipcRenderer.removeListener('gh:workItemMutated', listener)
  },
  diagnoseAuth: (args?: { host?: string }) => ipcRenderer.invoke('gh:diagnoseAuth', args)
} satisfies PreloadApi['gh']
