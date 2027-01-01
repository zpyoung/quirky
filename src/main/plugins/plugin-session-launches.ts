import { createHash } from 'node:crypto'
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

const CHAT_LAUNCH = 'chat-'

export function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/** The same request id for every try of one operation, in the UUID shape the RPC methods require. */
export function requestIdOf(key: string): string {
  const hex = digest(key)
  return [0, 8, 12, 16, 20].map((start, i) => hex.slice(start, [8, 12, 16, 20, 32][i])).join('-')
}

export function mintLaunchId(key: string): string {
  return `${Date.now()}-${digest(key).slice(0, 32)}`
}

// The prefix marks the row, which can't take a field: an older host refuses a row it can't read.
export function mintChatLaunchId(key: string): string {
  return `${CHAT_LAUNCH}${mintLaunchId(key)}`
}

export function isChatLaunch(row: Pick<LaunchRow, 'launchId'>): boolean {
  return row.launchId.startsWith(CHAT_LAUNCH)
}

/** The id of the message a chat was started with. */
export function chatLaunchMessageId(row: LaunchRow): string {
  return row.launchId.slice(CHAT_LAUNCH.length)
}

/** Only a chat started with `startChat` can run without a tab. */
export function isLaunchedChatLive(
  row: Pick<LaunchRow, 'launchId'>,
  chat: { open: boolean; running: boolean }
) {
  return chat.open || (isChatLaunch(row) && chat.running)
}

type LaunchLookup = { starting: boolean; launch: FoundLaunch | undefined }
type FindLaunch = (operationKey: string) => Promise<LaunchLookup>

const finders = new WeakMap<object, FindLaunch>()

/** Lets the host find what became of a plugin's launch, also once its plugin is gone. */
export function bindLaunchFinder(runtime: object, find: FindLaunch): void {
  finders.set(runtime, find)
}

export function launchFinderOf(runtime: object): FindLaunch | undefined {
  return finders.get(runtime)
}

/** What it takes to find a session again. A lost launch reply leaves the rest unknown. */
export type SessionAddress = Omit<StartedSession, 'agent' | 'model'>
/** A launch whose session may be known only from this host's launch ledger. */
export type FoundLaunch = Omit<LaunchRow, 'session'> & {
  session?: SessionAddress & { agent: string | null }
}
