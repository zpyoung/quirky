import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { workspaceHandle } from '../contracts/scope-v1'

const query = z.strictObject({
  workspaceId: workspaceHandle.optional(),
  skill: z.string().max(256).optional()
})

/** Agent pickers need names; a launch needs eligibility for just its own skill. */
export async function readScopeAgentCatalog(context: Context, projectKey: string, raw: unknown) {
  const { workspaceId, skill } = query.parse(raw)
  const directory = await context.sessions.agents({
    projectKey,
    ...(workspaceId ? { workspaceId } : {}),
    ...(context.contracts?.['sessions.catalog'] === 1 ? { details: true } : {})
  })
  const skills = directory.skills ?? []
  return {
    agents: directory.agents
      .toSorted((a, b) => Number(b.isDefault) - Number(a.isDefault))
      .map((entry) => ({
        agent: entry.id,
        defaultModel: entry.defaultModel ?? null,
        isStructuredNativeChat:
          entry.isStructuredNativeChat ??
          entry.starts?.some((start) => start.surface === 'chat') ??
          false,
        skills: skill && entry.skills?.includes(skill) ? [skill] : []
      })),
    skills: skill ? skills.filter((name) => name === skill) : skills,
    canContinue: true
  }
}
