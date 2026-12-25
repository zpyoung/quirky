import { z } from 'zod'
import type { AgentSessionRecord } from './agent-session-record'

const launchBounds = z.strictObject({
  v: z.literal(1),
  costMicros: z.number().int().positive().optional(),
  activeMs: z.number().int().positive().optional(),
  /** Set before the first process starts, so time counts from the request. */
  deadlineAt: z.number().int().positive().optional(),
  endedBy: z.enum(['cost', 'time', 'app-closed']).optional()
})

/** The limits a chat was started with, kept on its record for as long as the chat exists. */
export type AgentSessionLaunchBounds = z.infer<typeof launchBounds>
export type AgentSessionLimitEnd = NonNullable<AgentSessionLaunchBounds['endedBy']>

/** `unreadable` for a value this build doesn't know, such as a newer one's: that chat must not start. */
export function readAgentSessionLaunchBounds(
  record: Pick<AgentSessionRecord, 'launchBounds'>
): AgentSessionLaunchBounds | null | 'unreadable' {
  if (record.launchBounds === undefined) {
    return null
  }
  return launchBounds.safeParse(record.launchBounds).data ?? 'unreadable'
}

export function isLimitedAgentSession(record: Pick<AgentSessionRecord, 'launchBounds'>): boolean {
  return readAgentSessionLaunchBounds(record) !== null
}
