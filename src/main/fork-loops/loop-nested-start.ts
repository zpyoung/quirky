import { z } from 'zod'

/** Whom work is charged to: the loop, and its attempt or its race. */
export type LoopPayer = {
  loopId: string
  n: number | null
  attempt: number | null
  raceId: string | null
}

export const NestedOriginSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('plugin'),
    pluginKey: z.string(),
    projectKey: z.string(),
    operationId: z.string(),
    leaseId: z.string().nullable()
  }),
  z.object({ kind: z.literal('direct'), launchId: z.string() })
])
/** What asked for the agent. Asked twice, it names the same work. */
export type NestedOrigin = z.infer<typeof NestedOriginSchema>

export const NestedAddressSchema = z.object({
  surface: z.enum(['chat', 'terminal']),
  sessionId: z.string(),
  handle: z.string(),
  paneKey: z.string().nullable(),
  workspaceId: z.string(),
  startedAt: z.string(),
  /** What it had cost before its loop paid for it. Absent for an agent that started from nothing. */
  before: z.object({ costUsd: z.number().nullable(), isPartial: z.boolean() }).optional()
})
export type NestedAddress = z.infer<typeof NestedAddressSchema>

export function chatAddress(sessionId: string, workspaceId: string): NestedAddress {
  return {
    surface: 'chat',
    sessionId,
    handle: sessionId,
    paneKey: null,
    workspaceId,
    startedAt: new Date().toISOString()
  }
}

const NAMED_CHAT = 'chat:'
const REPLACING_CHAT = 'replacing-chat:'

/** A chat whose session is named before it is made, so a lost start can be looked up. */
export function namedChatOrigin(sessionId: string): Extract<NestedOrigin, { kind: 'direct' }> {
  return { kind: 'direct', launchId: `${NAMED_CHAT}${sessionId}` }
}

/**
 * A chat that goes on with the request of one that a loop pays for. Rows saved before the
 * `chat:` name existed carry this one in their origin, so it stays the name for replacements.
 */
export function replacingChatOrigin(sessionId: string): NestedOrigin {
  return { kind: 'direct', launchId: `${REPLACING_CHAT}${sessionId}` }
}

/** The session of such a chat; null for any other origin. Rows saved before the upgrade carry either name. */
export function namedChatOf(origin: NestedOrigin): string | null {
  if (origin.kind !== 'direct') {
    return null
  }
  for (const prefix of [NAMED_CHAT, REPLACING_CHAT]) {
    if (origin.launchId.startsWith(prefix)) {
      return origin.launchId.slice(prefix.length)
    }
  }
  return null
}

/** For whom a command works. Only the host knows: a plugin never gets this. */
export type LoopWorkCause = {
  payer: LoopPayer | null
  /** Someone at the app or a paired device asked, so a loop that ended can't refuse it. */
  isPerson: boolean
  /** Why the loops couldn't be asked. Nothing may start then, because it would go uncounted. */
  problem: string | null
}

export type NestedStart = {
  origin: NestedOrigin
  agent: string
  model: string | null
  cause: LoopWorkCause | undefined
  /** An agent that is there already and gets more to do. */
  continues?: NestedAddress
}

/** One agent start that a loop pays for. Exactly one of these is called. */
export type NestedRun = {
  /**
   * False when the loop was stopped meanwhile. A plugin's agent then has to be stopped by whoever
   * started it. Its launch is looked up when no address is given.
   */
  started(address?: NestedAddress): Promise<boolean>
  /** Only when this request provably started nothing. */
  notStarted(): void
  /** It may run, so its cost stays unknown until someone finds it or answers for it. */
  lost(): void
}

export type NestedAdmission =
  | { status: 'free' }
  | { status: 'refused'; reason: string }
  | { status: 'paid'; run: NestedRun }

/** What the plugin system asks of the loops when a plugin starts work. */
export type NestedWorkHost = {
  begin(start: NestedStart): Promise<NestedAdmission>
  scopeRequested(projectKey: string, operationId: string, cause: LoopWorkCause): void
  scopeGranted(projectKey: string, operationId: string, leaseId: string): void
  scopeRefused(projectKey: string, operationId: string): void
}
