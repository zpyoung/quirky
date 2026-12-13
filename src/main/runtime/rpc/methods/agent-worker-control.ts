import {
  structuredWorkerVerdict,
  terminalWorkerVerdict,
  type BotStructuredObservation,
  type BotTerminalObservation,
  type BotWorkerIdentity,
  type BotWorkerProbe,
  type BotWorkerStopOutcome
} from '../../../../shared/bots/bot-worker-control'
import { AgentWorkerIdentityParams } from '../../../../shared/rpc-contract/agent-worker-params'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { defineMethod } from '../core'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function observeTerminal(
  runtime: QuirkyRuntimeService,
  identity: Extract<BotWorkerIdentity, { kind: 'terminal' }>
): BotTerminalObservation | 'unverifiable' {
  try {
    const pane = runtime.resolveTerminalPane(identity.paneKey, identity.worktreeId)
    return { handle: pane.handle, ptyId: pane.ptyId, connected: pane.connected === true }
  } catch (error) {
    return errorText(error) === 'terminal_not_found' ? null : 'unverifiable'
  }
}

function observeStructured(sessionId: string): BotStructuredObservation | 'unverifiable' {
  const host = getStructuredAgentSessionHost()
  if (host === null) {
    return 'unverifiable'
  }
  const record = host.deps.store.getRecord(sessionId)
  if (record === null) {
    return null
  }
  const death = record.lease.deathEvidence
  return {
    claimStatus: record.lease.claimStatus,
    death: death === null ? null : { kind: death.kind, hostClosed: death.hostClosed === true }
  }
}

/** What this host can prove about one worker, by the exact identity its launch returned. */
export function probeAgentWorker(
  runtime: QuirkyRuntimeService,
  identity: BotWorkerIdentity
): BotWorkerProbe {
  if (identity.kind === 'structured') {
    const observed = observeStructured(identity.sessionId)
    return observed === 'unverifiable'
      ? { state: 'unverifiable', reason: 'no-session-host' }
      : structuredWorkerVerdict(observed)
  }
  const observed = observeTerminal(runtime, identity)
  return observed === 'unverifiable'
    ? { state: 'unverifiable', reason: 'pane-unreadable' }
    : terminalWorkerVerdict(identity, observed)
}

/**
 * Stops exactly one worker. A terminal stops only the PTY its identity proved, with
 * `targetOnly`, so every other pane of the worktree keeps running; a session is closed by its own
 * id. Anything it can't prove is refused, never approximated.
 */
async function stopAgentWorker(
  runtime: QuirkyRuntimeService,
  identity: BotWorkerIdentity
): Promise<BotWorkerStopOutcome> {
  const verdict = probeAgentWorker(runtime, identity)
  if (verdict.state === 'exited') {
    return { state: 'exited', reason: verdict.reason }
  }
  if (verdict.state === 'unverifiable') {
    return { state: 'refused', reason: verdict.reason }
  }
  if (identity.kind === 'structured') {
    const host = getStructuredAgentSessionHost()
    if (host === null) {
      return { state: 'refused', reason: 'no-session-host' }
    }
    // the chat stays readable and resumable; only its running child stops
    await host.close(identity.sessionId, 'evict')
    return { state: 'stopped' }
  }
  if (verdict.ptyId === null) {
    return { state: 'refused', reason: 'identity-unproven' }
  }
  const stopped = await runtime.stopExactTerminalsForWorktree(
    `id:${identity.worktreeId}`,
    [verdict.ptyId],
    { targetOnly: true }
  )
  return stopped.stoppedPtyIds.includes(verdict.ptyId)
    ? { state: 'stopped' }
    : { state: 'refused', reason: 'terminal_exact_stop_failed' }
}

/** Assignment upkeep reads and stops the workers bots launched, here or on a paired host. */
export const AGENT_WORKER_METHODS = [
  defineMethod({
    name: 'agent.workerState',
    permission: 'workspace',
    params: AgentWorkerIdentityParams,
    handler: (params, { runtime }): BotWorkerProbe => probeAgentWorker(runtime, params)
  }),
  defineMethod({
    name: 'agent.workerStop',
    permission: 'workspace',
    params: AgentWorkerIdentityParams,
    handler: (params, { runtime }): Promise<BotWorkerStopOutcome> =>
      stopAgentWorker(runtime, params)
  })
]
