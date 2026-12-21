import { ipcMain } from 'electron'
import { listAssignableUsersForProject } from '../jira/issues'

function normalizeSiteId(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** Registers project-scoped user search, which no runtime method serves. */
export function registerJiraUserSearchHandlers(): void {
  ipcMain.handle(
    'jira:listAssignableUsersForProject',
    async (_event, args: { projectIdOrKey: string; query?: string; siteId?: string }) => {
      if (typeof args?.projectIdOrKey !== 'string' || !args.projectIdOrKey.trim()) {
        return []
      }
      return listAssignableUsersForProject(
        args.projectIdOrKey.trim(),
        typeof args.query === 'string' ? args.query : undefined,
        normalizeSiteId(args.siteId)
      )
    }
  )
}
