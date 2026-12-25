import { z } from 'zod'
import { projectScope } from './project-catalog'

/** Without the person's own settings and keys, apart from the agent's own sign-in. */
export const sessionIsolationSchema = z.literal('no-personal-settings')

export const sessionAccessSupportParams = z.strictObject({
  projectKey: projectScope,
  agent: z.string().min(1).max(64)
})

export const sessionAccessSupportResult = z.strictObject({
  isolated: z.boolean(),
  /** The only tools of a chat that just reads; null when Quirky can't hold this agent to a list. */
  readOnlyTools: z.array(z.string()).nullable(),
  /** `denied` only once that was seen to hold for shell commands and file tools. */
  filesOutsideWorkspace: z.enum(['denied', 'not-denied']),
  /** Why the agent can't be isolated, or what about it isn't proven yet. */
  reason: z.string().min(1).max(1000).nullable()
})

export type SessionIsolation = z.infer<typeof sessionIsolationSchema>
export type SessionAccessSupportParams = z.infer<typeof sessionAccessSupportParams>
export type SessionAccessSupportResult = z.infer<typeof sessionAccessSupportResult>
