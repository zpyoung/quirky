import { ipcRenderer } from 'electron'
import type { NestedRepoScanResult } from '../../shared/project-group-types'
import type { PreloadApi } from '../api-types'

export const projectGroupsApi = {
  scanNested: (args) => ipcRenderer.invoke('projectGroups:scanNested', args),
  cancelNestedScan: (args) => ipcRenderer.invoke('projectGroups:cancelNestedScan', args),
  onNestedScanProgress: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { scanId: string; scan: NestedRepoScanResult }
    ) => callback(data)
    ipcRenderer.on('projectGroups:scanNestedProgress', listener)
    return () => ipcRenderer.removeListener('projectGroups:scanNestedProgress', listener)
  }
} satisfies PreloadApi['projectGroups']
