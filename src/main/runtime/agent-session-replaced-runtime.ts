// The instance lock proves earlier app runtimes lost their direct provider pipes. A kept relay's
// pipes belong to the daemon, so replacing the app says nothing about that generation's work.

import type { AgentSessionQuirkyStopCause } from '../../shared/agent-session-quirky-stop'
import { restorableAgentSessionRelay } from '../../shared/agent-session-record'
import type { AgentSessionStoreState } from './agent-session-store-state'

export type AgentSessionReplacedRuntime = {
  /** The highest fence a replaced runtime granted; every lower fence was granted before it. */
  fence: number
  /** The last renewal of the owner loaded at `fence`, its last proof of life. */
  lastProvenAliveAt?: number
  /** How the runtime holding the owner loaded at `fence` ended, when its record says. */
  runtimeEnd?: AgentSessionQuirkyStopCause
}

/** One entry per chat whose fences were all granted by runtimes this one replaced. */
export function agentSessionReplacedRuntimes(
  state: AgentSessionStoreState,
  args: { hostId: string; incarnation: string }
): ReadonlyMap<string, AgentSessionReplacedRuntime> {
  const replaced = new Map<string, AgentSessionReplacedRuntime>()
  for (const [sessionId, record] of state.records) {
    const { lease } = record
    const owner = lease.ownerProcess
    // A terminal's own agent never wrote through Quirky's pipes; another host's runtime is not one this
    // replaced; and an owner this runtime recorded (a host reinstalled in one process) may still be held.
    if (
      lease.claimStatus === 'conflicted' ||
      (owner && (owner.hostId !== args.hostId || owner.runtime === args.incarnation))
    ) {
      continue
    }
    if (restorableAgentSessionRelay(record)) {
      if (lease.runtimeFence > 0) {
        replaced.set(sessionId, { fence: lease.runtimeFence - 1 })
      }
      continue
    }
    const runtimeEnd = owner?.runtime ? state.runtimeEnds?.get(owner.runtime) : undefined
    replaced.set(sessionId, {
      fence: lease.runtimeFence,
      ...(owner ? { lastProvenAliveAt: lease.lastRenewedAt } : {}),
      ...(runtimeEnd ? { runtimeEnd } : {})
    })
  }
  return replaced
}
