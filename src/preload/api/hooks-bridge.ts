import { ipcRenderer } from 'electron'
import type { WorktreeSetupLaunch } from '../../shared/worktree/launch-types'
import type { PreloadApi } from '../api-types'

export const hooksApi = {
  createIssueCommandRunner: (args: {
    repoId: string
    worktreePath: string
    command: string
  }): Promise<WorktreeSetupLaunch> => ipcRenderer.invoke('hooks:createIssueCommandRunner', args)
} satisfies PreloadApi['hooks']
