import { readAgentSessionLaunchBounds } from '../../../shared/agent-session-launch-bounds'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type { FreshStartEndingLimit } from '../../../shared/fresh-start'

/** A read-only chat stays one, and so also stays without the person's own settings. */
export function endingLimitsOf(
  record: Pick<AgentSessionRecord, 'launchBounds'>
): FreshStartEndingLimit[] {
  const bounds = readAgentSessionLaunchBounds(record)
  if (bounds === null || bounds === 'unreadable') {
    return []
  }
  const ends: Record<FreshStartEndingLimit, boolean> = {
    time: bounds.activeMs !== undefined || bounds.deadlineAt !== undefined,
    cost: bounds.costMicros !== undefined,
    isolation: bounds.isIsolated === true && bounds.access === undefined
  }
  return (['time', 'cost', 'isolation'] as const).filter((limit) => ends[limit])
}
