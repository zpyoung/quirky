import { z } from 'zod'
import type { AgentSessionRecord } from './agent-session-record'

const launchBounds = z
  .strictObject({
    v: z.literal(1),
    costMicros: z.number().int().positive().optional(),
    /** The limit the chat was started with, once a lower one took its place. */
    askedCostMicros: z.number().int().positive().optional(),
    activeMs: z.number().int().positive().optional(),
    /** Set before the first process starts, so time counts from the request. */
    deadlineAt: z.number().int().positive().optional(),
    endedBy: z.enum(['cost', 'time', 'app-closed']).optional(),
    /** Runs without the person's own settings and keys, at every start. */
    isIsolated: z.literal(true).optional(),
    /**
     * A plugin's disposable write chat: held to its own folder with no delivery route, and
     * refused at every start unless the workspace is self-contained and the cost limit meters it.
     */
    restricted: z.literal(true).optional(),
    /** Gets only tools that read, for its own folder, at every start. Never without `isIsolated`. */
    access: z.literal('read-only').optional(),
    /** Its agent came with other tools than `access` allows, so it never starts again. */
    toolsProblem: z.string().min(1).max(1000).optional()
  })
  .refine(
    ({ access, isIsolated, restricted }) =>
      (access === undefined || isIsolated === true) &&
      (restricted === undefined || isIsolated === true)
  )

/** The limits a chat was started with, kept on its record for as long as the chat exists. */
export type AgentSessionLaunchBounds = z.infer<typeof launchBounds>
export type AgentSessionLimitEnd = NonNullable<AgentSessionLaunchBounds['endedBy']>

export const UNREADABLE_LAUNCH_BOUNDS = 'This chat has limits this version of Quirky cannot read.'

/** `unreadable` for a value this build doesn't know, such as a newer one's: that chat must not start. */
export function readAgentSessionLaunchBounds(
  record: Pick<AgentSessionRecord, 'launchBounds'>
): AgentSessionLaunchBounds | null | 'unreadable' {
  if (record.launchBounds === undefined) {
    return null
  }
  return launchBounds.safeParse(record.launchBounds).data ?? 'unreadable'
}

export function isIsolatedAgentSession(record: Pick<AgentSessionRecord, 'launchBounds'>): boolean {
  const bounds = readAgentSessionLaunchBounds(record)
  return bounds !== null && bounds !== 'unreadable' && bounds.isIsolated === true
}

export function isReadOnlyChat(record: Pick<AgentSessionRecord, 'launchBounds'>): boolean {
  const bounds = readAgentSessionLaunchBounds(record)
  return bounds !== null && bounds !== 'unreadable' && bounds.access === 'read-only'
}

/** A plugin's disposable write chat, held to its own folder at every start. */
export function isRestrictedAgentSession(record: {
  launchBounds?: AgentSessionRecord['launchBounds']
}): boolean {
  const bounds = readAgentSessionLaunchBounds(record)
  return bounds !== null && bounds !== 'unreadable' && bounds.restricted === true
}
/** Whether a copy of the chat could get tools that the chat itself was never given. */
export function mayBeReadOnlyChat(record: Pick<AgentSessionRecord, 'launchBounds'>): boolean {
  return isReadOnlyChat(record) || readAgentSessionLaunchBounds(record) === 'unreadable'
}

export function isLimitedAgentSession(record: Pick<AgentSessionRecord, 'launchBounds'>): boolean {
  return readAgentSessionLaunchBounds(record) !== null
}
