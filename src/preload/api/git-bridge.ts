import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../api-types'

export const gitApi = {
  setStatusUpstreamRefWatch: (args) => ipcRenderer.invoke('git:setStatusUpstreamRefWatch', args),
  findHugeFoldersToIgnore: (args) => ipcRenderer.invoke('git:findHugeFoldersToIgnore', args),
  appendGitignore: (args) => ipcRenderer.invoke('git:appendGitignore', args)
} satisfies PreloadApi['git']
