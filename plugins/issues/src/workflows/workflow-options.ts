import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { sessionsUnavailable } from '../agent-start-options'
import type { IssueStore } from '../issue-store'
import type { ProjectCatalog } from '../projects'
import { workflowProviders } from './workflow-providers'

type OptionsHost = Pick<
  Context,
  'requests' | 'repositoryReviews' | 'botItems' | 'sessions' | 'contracts'
> & { jobs: Pick<Context['jobs'], 'verify'> }

async function listAgents(context: OptionsHost, projectKey: string) {
  const reason = sessionsUnavailable(context)
  if (reason) {
    return { agents: [], reason }
  }
  try {
    const { agents } = await context.sessions.agents({ projectKey })
    return { agents, reason: null }
  } catch (error) {
    return { agents: [], reason: error instanceof Error ? error.message : String(error) }
  }
}

/** The choices the rule editor offers. A provider that fails leaves its list empty and says why. */
export async function workflowOptions(
  store: IssueStore,
  context: OptionsHost,
  catalog: ProjectCatalog,
  projectKey: string,
  input: unknown
) {
  z.strictObject({ projectKey: z.literal(projectKey) }).parse(input)
  const [{ listing }, { agents, reason }] = await Promise.all([
    workflowProviders(store, context, projectKey, catalog),
    listAgents(context, projectKey)
  ])
  return {
    pipelines: listing.pipelines.flatMap(({ id, valid, definition }) =>
      valid && definition ? [{ id, name: definition.name }] : []
    ),
    repos: listing.repos.map(({ id, label, baseRef }) => ({ id, label, baseRef })),
    workstreams: listing.workstreams.flatMap(({ id, name, archived }) =>
      archived ? [] : [{ id, name }]
    ),
    bots: listing.bots.map(({ id, name }) => ({ id, name })),
    agents: agents.map(({ id, label }) => ({ id, label })),
    unavailable: { ...listing.unavailable, ...(reason ? { agents: reason } : {}) }
  }
}
