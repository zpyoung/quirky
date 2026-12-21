import type { JiraUser } from '../../shared/jira-types'

export type JiraApi = {
  listAssignableUsersForProject: (args: {
    projectIdOrKey: string
    query?: string
    siteId?: string
  }) => Promise<JiraUser[]>
}
