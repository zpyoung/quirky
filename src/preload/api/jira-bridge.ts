import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../api-types'

export const jiraApi = {
  listAssignableUsersForProject: (args: {
    projectIdOrKey: string
    query?: string
    siteId?: string
  }) => ipcRenderer.invoke('jira:listAssignableUsersForProject', args)
} satisfies PreloadApi['jira']
