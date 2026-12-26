import { z } from 'zod'
import { projectScope } from './project-catalog'

/** Without the person's own settings and keys, apart from the agent's own sign-in. */
export const sessionIsolationSchema = z.literal('no-personal-settings')

/** Held to `readOnlyTools` in its own folder. Always starts as isolated too. */
export const sessionAccessSchema = z.literal('read-only')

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
   * File tools of an isolated chat, edits included, are held to its workspace (control files such as
   * `.git` writes denied). Shell containment is `filesOutsideWorkspace`. Absent on older hosts.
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
