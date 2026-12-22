import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { buildIssueStartPrompt } from './issue-start-prompt'
import { issueWorktreeName } from './issue-ids'
import { projectIdentityFor } from './issue-project-resolution'
import type { IssuesService } from './issues-service'
import type { ProjectCatalog } from './projects'

/** Why this host cannot list or drive sessions, or null when it can. */
export function sessionsUnavailable(context: Pick<Context, 'contracts'>): string | null {
  return context.contracts?.sessions === 1 && context.contracts['sessions.directory'] === 1
    ? null
    : 'This host cannot start agents for plugins. Update Quirky on the host.'
}

export function projectRepos(projectKey: string, catalog: ProjectCatalog): { id: string }[] {
  if (projectKey.startsWith('folder:')) {
    return []
  }
  const known = new Set(catalog.repos.map((repo) => repo.id))
  return (projectIdentityFor(projectKey, catalog)?.sourceRepoIds ?? [])
    .filter((id) => known.has(id))
    .map((id) => ({ id }))
}

/** What the start dialog offers for one project, with a default prompt when an issue is named. */
export async function agentOptions(
  context: Context,
  service: IssuesService,
  catalog: ProjectCatalog,
  projectKey: string,
  input: unknown
) {
  const { id } = z
    .strictObject({ projectKey: z.literal(projectKey), id: z.string().min(1).optional() })
    .parse(input)
  let unavailable = sessionsUnavailable(context)
  let agents: Awaited<ReturnType<Context['sessions']['agents']>>['agents'] = []
  let sessions: Awaited<ReturnType<Context['sessions']['list']>>['sessions'] = []
  if (!unavailable) {
    try {
      const [available, open] = await Promise.all([
        context.sessions.agents({ projectKey }),
        context.sessions.list({ projectKey })
      ])
      agents = available.agents
      sessions = open.sessions
    } catch {
      unavailable = 'Agents could not be listed. Check project access and the host connection.'
    }
  }
  const options = {
    agents,
    sessions,
    repos: context.contracts?.workspaces === 1 ? projectRepos(projectKey, catalog) : [],
    folder: projectKey.startsWith('folder:'),
    unavailable
  }
  if (!id) {
    return options
  }
  const { issue, activity } = await service.get({ id, target: { project: projectKey } })
  return {
    ...options,
    prompt: buildIssueStartPrompt(issue, activity),
    name: issueWorktreeName(issue.id, issue.title)
  }
}
