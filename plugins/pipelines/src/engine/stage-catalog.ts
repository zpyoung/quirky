import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { EnabledAgentDescriptor, SkillAvailabilityLookup } from './cast-resolver'

const catalogSchema = z.object({
  agents: z.array(
    z.object({
      agent: z.string().min(1),
      defaultModel: z.string().nullable(),
      isStructuredNativeChat: z.boolean(),
      skills: z.array(z.string())
    })
  ),
  skills: z.array(z.string()),
  canContinue: z.boolean()
})

export type StageCatalog = z.infer<typeof catalogSchema>
export type ReadStageCatalog = (
  projectKey: string,
  workspaceId?: string,
  skill?: string | null
) => Promise<StageCatalog | null>

/** The execution plugin owns the session grant. A host without this route keeps its original default. */
export function stageCatalogReader(context: Context): ReadStageCatalog {
  return async (projectKey, workspaceId, skill) => {
    if (!context.contracts?.['sessions.catalog']) {
      return null
    }
    const reply = await context.requests.send({
      pluginKey: 'quirky.workstreams',
      projectKey,
      name: 'scope.agentCatalog',
      version: 1,
      input: { ...(workspaceId ? { workspaceId } : {}), ...(skill ? { skill } : {}) }
    })
    if (!reply.available) {
      return null
    }
    return catalogSchema.parse(reply.result)
  }
}

export function stageCandidates(
  catalog: StageCatalog | null,
  skill: string | null
): {
  enabledAgents: readonly EnabledAgentDescriptor[]
  skillAvailability?: SkillAvailabilityLookup
} {
  if (!catalog) {
    return {
      enabledAgents: [{ agent: 'claude', defaultModel: null, isStructuredNativeChat: true }]
    }
  }
  return {
    enabledAgents: catalog.agents,
    ...(skill
      ? {
          skillAvailability: {
            existsOnHost: catalog.skills.includes(skill),
            forAgent: (agent: string) => ({
              canLoad: catalog.agents.some(
                (item) => item.agent === agent && item.skills.includes(skill)
              )
            })
          }
        }
      : {})
  }
}
