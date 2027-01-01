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
     * Gets only tools that read (`read-only`), or a plugin's disposable write chat held to its
     * own folder with no delivery route (`restricted`), at every start. Never without `isIsolated`.
     */
    access: z.enum(['read-only', 'restricted']).optional(),
    /** The exact canonical disposable folder a restricted chat was approved for, at every start. */
    disposablePath: z.string().min(1).max(4096).optional(),
    /** Its agent came with other tools than `access` allows, so it never starts again. */
    toolsProblem: z.string().min(1).max(1000).optional()
  })
  .refine(({ access, isIsolated }) => access === undefined || isIsolated === true)
  .refine(({ access, disposablePath }) => access !== 'restricted' || disposablePath !== undefined)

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
  return bounds !== null && bounds !== 'unreadable' && bounds.access === 'restricted'
}
/** The exact disposable folder a restricted chat was approved for, or null for any other chat. */
export function restrictedDisposablePath(record: {
  launchBounds?: AgentSessionRecord['launchBounds']
}): string | null {
  const bounds = readAgentSessionLaunchBounds(record)
  return bounds !== null && bounds !== 'unreadable' && bounds.access === 'restricted'
    ? (bounds.disposablePath ?? null)
    : null
}

/** Whether a copy of the chat could get access that the chat itself was never given. */
export function copyMayGainAccess(record: Pick<AgentSessionRecord, 'launchBounds'>): boolean {
  const bounds = readAgentSessionLaunchBounds(record)
  return bounds === 'unreadable' || bounds?.access !== undefined
}

export function isLimitedAgentSession(record: Pick<AgentSessionRecord, 'launchBounds'>): boolean {
  return readAgentSessionLaunchBounds(record) !== null
}
