import { z } from 'zod'
import { projectScope } from './project-catalog'
export const toolName = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)

export const toolRequest = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('list'), projectKey: projectScope }),
  z.strictObject({
    method: z.literal('call'),
    projectKey: projectScope,
    name: toolName,
    input: z.record(z.string(), z.json())
  })
])
export const toolCatalog = z
  .strictObject({
    skill: z.strictObject({ name: toolName, instructions: z.string().min(1).max(16384) }),
    tools: z
      .array(
        z.strictObject({
          name: toolName,
          description: z.string().min(1).max(1024),
          inputSchema: z.looseObject({
            type: z.literal('object'),
            properties: z.record(z.string(), z.unknown())
          })
        })
      )
      .max(128)
  })
  .refine(({ tools }) => new Set(tools.map((t) => t.name)).size === tools.length)
export const toolResult = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), value: z.json() }),
  z.object({
    ok: z.literal(false),
    code: z.string(),
    message: z.string(),
    details: z.json().optional()
  })
])
