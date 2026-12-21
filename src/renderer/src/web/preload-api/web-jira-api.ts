import type { PreloadApi } from '../../../../preload/api-types'
import { callRuntimeResult } from './web-runtime-calls'

export function createWebJiraApi(): PreloadApi['jira'] {
  return {
    // Why: servers expose no project-scoped user search; match the remote-environment fallback.
    listAssignableUsersForProject: ({ query, siteId }) =>
      callRuntimeResult('jira.searchUsers', { query, siteId }, 30_000)
  }
}
