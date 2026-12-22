import { ipcRenderer } from 'electron'
import type { Repo } from '../../shared/repo-types'
import type { PreloadApi } from '../api-types'
import { callOwnRuntime } from './own-runtime-call'

export const reposApi = {
  list: async () => (await callOwnRuntime<{ repos: Repo[] }>('repo.list')).repos,

  add: (args) => callOwnRuntime<{ repo: Repo }>('repo.add', args),

  create: (args) => callOwnRuntime<{ repo: Repo } | { error: string }>('repo.create', args),

  getDefaultCreateProjectParent: async (): Promise<string> =>
    (await callOwnRuntime<{ parentPath: string }>('repo.defaultCreateParent')).parentPath,

  removeForHost: (args) => ipcRenderer.invoke('repos:removeForHost', args),

  reorder: (args) => callOwnRuntime<{ status: 'applied' | 'rejected' }>('repo.reorder', args),

  reorderForHost: (args) => ipcRenderer.invoke('repos:reorderForHost', args),

  update: async ({ repoId, hostId, updates }) => {
    try {
      const params = { repo: repoId, ...(hostId ? { repoHostId: hostId } : {}), updates }
      return (await callOwnRuntime<{ repo: Repo }>('repo.update', params)).repo
    } catch (error) {
      // a repo that is gone answers as no row, which callers already handle
      if (error instanceof Error && error.message === 'repo_not_found') {
        return null
      }
      throw error
    }
  },

  pickFolder: () => ipcRenderer.invoke('repos:pickFolder'),

  pickFolders: () => ipcRenderer.invoke('repos:pickFolders'),

  pickDirectory: () => ipcRenderer.invoke('repos:pickDirectory'),

  clone: (args) => ipcRenderer.invoke('repos:clone', args),

  cloneAbort: () => ipcRenderer.invoke('repos:cloneAbort'),

  onCloneProgress: (callback: (data: { phase: string; percent: number }) => void): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { phase: string; percent: number }
    ) => callback(data)
    ipcRenderer.on('repos:clone-progress', listener)
    return () => ipcRenderer.removeListener('repos:clone-progress', listener)
  },

  getGitUsername: (args: { repoId: string }): Promise<string> =>
    ipcRenderer.invoke('repos:getGitUsername', args),

  onChanged: (callback: () => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent) => callback()
    ipcRenderer.on('repos:changed', listener)
    return () => ipcRenderer.removeListener('repos:changed', listener)
  }
} satisfies PreloadApi['repos']
