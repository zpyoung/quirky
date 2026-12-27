import { z } from 'zod'
import { projectScope } from './project-catalog'

/** Without the person's own settings and keys, apart from the agent's own sign-in. */
export const sessionIsolationSchema = z.literal('no-personal-settings')

/**
 * Held to `readOnlyTools` in its own folder (`read-only`), or a disposable write chat held to
 * its own folder with no delivery route and a metered cost limit (`restricted`).
 * Always starts as isolated too.
 */
export const sessionAccessSchema = z.enum(['read-only', 'restricted'])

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
  /**
   * Every tool the agent may use is held to its workspace, shell commands included. A host that
   * holds only its file tools there must still answer `not-confined`. Absent on older hosts.
   */
  workspaceWrites: z.enum(['confined', 'not-confined']).optional(),
  /**
   * The host ends the reply in progress at the cost limit, so the limit is a hard cap on spend.
   * False while enforcement is between replies. Absent on older hosts.
   */
  hardCostCap: z.boolean().optional(),
  /** Why the agent can't be isolated or held to reading, or what about it isn't proven yet. */
  reason: z.string().min(1).max(1000).nullable()
})

export type SessionIsolation = z.infer<typeof sessionIsolationSchema>
export type SessionAccess = z.infer<typeof sessionAccessSchema>
export type SessionAccessSupportParams = z.infer<typeof sessionAccessSupportParams>
export type SessionAccessSupportResult = z.infer<typeof sessionAccessSupportResult>
