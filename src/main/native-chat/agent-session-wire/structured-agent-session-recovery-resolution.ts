/**
 * Exits from the `recovering` stage. A session lands there when evidence about its owner was
 * unavailable; this re-asks with present-time evidence and always concludes. A dead owner is
 * evicted on proof. A live one is stopped by identity and evicted once
 * proven gone. One that outlives the stop, or whose identity cannot be verified, is released
 * anyway: its transport died with the runtime that held it, so nothing can drive it, and no signal
 * is sent to a pid that cannot be verified as the one recorded. Windows never signals a saved pid
 * at all: Quirky stops a Windows tree only through a child it still holds. Only a conflicted claim,
 * which is how a terminal owner an older build recorded now loads, is waited out and never
 * stopped: it is the user's own agent, and its exit is its way out.
 */

import {
  isProvenAliveProbe,
  isProvenDeadProbe,
  type AgentSessionOwnerProbe
} from '../../../shared/agent-session-lease-adjudication'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import { PROVIDER_SUPERVISOR_MAX_STOP_MS } from '../../provider-process/provider-process-supervisor'
import { releaseUnprovenAgentSessionOwner } from '../../runtime/agent-session-lease-transitions'
import type { AgentSessionRecordStore } from '../../runtime/agent-session-record-store'
import { probeIncompleteProviderRelay } from '../../runtime/structured-provider-relay'

export type StructuredSessionRecoveryStopSignal = 'SIGTERM' | 'SIGKILL'

export type StructuredSessionRecoveryResolutionDeps = {
  store: AgentSessionRecordStore
  probeRecord: (record: AgentSessionRecord) => Promise<AgentSessionOwnerProbe>
  now: () => number
  stopOwnerProcess?: (pid: number, signal: StructuredSessionRecoveryStopSignal) => void
  /** The recorded owner serves other sessions too, so recovery releases this one and never signals it. */
  ownerShared?: (record: AgentSessionRecord) => boolean
  delay?: (ms: number) => Promise<void>
  platform?: NodeJS.Platform
}

const STOP_PROBE_INTERVAL_MS = 250
// POSIX only: Windows never signals a recorded owner. The owner is its provider supervisor, which
// exits only after its provider group. A SIGKILL that lands first leaves the group running, so
// SIGTERM outlasts its stop.
const STOP_PROBES: Record<StructuredSessionRecoveryStopSignal, number> = {
  SIGTERM: Math.ceil(PROVIDER_SUPERVISOR_MAX_STOP_MS / STOP_PROBE_INTERVAL_MS) + 1,
  SIGKILL: 4
}

const UNRESOLVED_REFUSALS: ReadonlySet<string> = new Set([
  'agent_session_ownership_unknown',
  'agent_session_checkpoint_stale',
  'execution_owner_reconciling',
  'agent_session_identity_required'
])

export async function resolveStructuredSessionRecovery(
  deps: StructuredSessionRecoveryResolutionDeps,
  sessionId: string
): Promise<'resolved' | 'unresolved' | 'not-applicable'> {
  const record = deps.store.getRecord(sessionId)
  if (record?.lease.handoffStage !== 'recovering') {
    return 'not-applicable'
  }
  const incomplete = await probeIncompleteProviderRelay(record, true).catch(
    (): AgentSessionOwnerProbe => ({
      outcome: 'indeterminate',
      reason: 'relay launch is unresolved'
    })
  )
  let probe = incomplete ?? (await deps.probeRecord(record))
  const owner = record.lease.ownerProcess
  if (record.lease.pendingRelay && probe.outcome !== 'reservation-unused') {
    return 'unresolved'
  }
  if (
    owner &&
    (record.lease.claimStatus === 'conflicted' || owner.relay) &&
    !isProvenDeadProbe(probe)
  ) {
    // A relay holds the transport independently of this runtime and may still have output to replay.
    return 'unresolved'
  }
  if (owner && isProvenAliveProbe(probe)) {
    if (owner.hostId !== deps.store.hostId) {
      return 'unresolved'
    }
    if ((deps.platform ?? process.platform) !== 'win32' && deps.ownerShared?.(record) !== true) {
      probe = await stopOwnerAndReprobe(deps, record, owner.pid)
    }
  }
  try {
    await (owner && !isProvenDeadProbe(probe)
      ? deps.store.transitionHandoff(sessionId, (latest) =>
          releaseUnprovenAgentSessionOwner({
            record: latest,
            expectedFence: record.lease.runtimeFence,
            now: deps.now()
          })
        )
      : deps.store.evictProvenDeadOwner({
          sessionId,
          expectedFence: record.lease.runtimeFence,
          probe,
          now: deps.now()
        }))
    return 'resolved'
  } catch (error) {
    const code = error instanceof Error ? error.message : String(error)
    if (UNRESOLVED_REFUSALS.has(code)) {
      // The record moved under this resolution; the next attempt re-asks against what it is now.
      return 'unresolved'
    }
    throw error
  }
}

async function stopOwnerAndReprobe(
  deps: StructuredSessionRecoveryResolutionDeps,
  record: AgentSessionRecord,
  pid: number
): Promise<AgentSessionOwnerProbe> {
  const stop = deps.stopOwnerProcess ?? defaultStopOwnerProcess
  const delay = deps.delay ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
  let probe: AgentSessionOwnerProbe = { outcome: 'indeterminate', reason: 'owner stop requested' }
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    // Resolution runs outside the session's serialize: a lease that moved names a pid not ours.
    if (!leaseStillNamesOwner(deps.store.getRecord(record.sessionId), record)) {
      return probe
    }
    stop(pid, signal)
    for (let attempt = 0; attempt < STOP_PROBES[signal]; attempt += 1) {
      probe = await deps.probeRecord(record)
      if (isProvenDeadProbe(probe)) {
        return probe
      }
      await delay(STOP_PROBE_INTERVAL_MS)
    }
  }
  return probe
}

function leaseStillNamesOwner(
  current: AgentSessionRecord | null,
  probed: AgentSessionRecord
): boolean {
  const owner = current?.lease.ownerProcess
  const expected = probed.lease.ownerProcess
  return (
    current?.lease.runtimeFence === probed.lease.runtimeFence &&
    owner?.pid === expected?.pid &&
    owner?.processStartTimeMs === expected?.processStartTimeMs
  )
}

function defaultStopOwnerProcess(pid: number, signal: StructuredSessionRecoveryStopSignal): void {
  try {
    process.kill(pid, signal)
  } catch {
    // Already gone or not ours to signal; the next probe supplies the actual proof.
  }
}
