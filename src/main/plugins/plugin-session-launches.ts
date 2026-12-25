import { z } from 'zod'

const startedSession = z.strictObject({
  sessionId: z.string(),
  surface: z.enum(['chat', 'terminal']),
  agent: z.string(),
  model: z.string().nullable(),
  startedAt: z.string(),
  handle: z.string(),
  paneKey: z.string().nullable()
})

/** Written before the launcher is called, so a retry reuses its launch id; `session` follows. */
export const launchRow = z.strictObject({
  pluginKey: z.string(),
  projectKey: z.string(),
  workspaceId: z.string(),
  hostId: z.string(),
  launchId: z.string(),
  session: startedSession.optional(),
  promptUndelivered: z.literal(true).optional()
})

export type LaunchRow = z.infer<typeof launchRow>
export type StartedSession = z.infer<typeof startedSession>
/** What it takes to find a session again. A lost launch reply leaves the rest unknown. */
export type SessionAddress = Omit<StartedSession, 'agent' | 'model'>
/** A launch whose session may be known only from this host's launch ledger. */
export type FoundLaunch = Omit<LaunchRow, 'session'> & {
  session?: SessionAddress & { agent: string | null }
}
