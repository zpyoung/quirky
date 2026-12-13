import { join } from 'node:path'
import type { AgentLaunchResult } from '../../../../shared/agent-launch-intent'
import type { AgentWorkerLaunchOrigin } from '../../../../shared/agent-worker-launch-proof'
import type { z } from 'zod'
import {
  claimedLeaseVerdict,
  type BotClaimedLease,
  type BotWorkerProbe,
  type BotWorkerStopOutcome
} from '../../../../shared/bots/bot-worker-control'
import {
  AgentWorkerClaimParams,
  AgentWorkerControlParams
} from '../../../../shared/rpc-contract/agent-worker-params'
import type { TuiAgent } from '../../../../shared/tui-agent'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import { getProfileUserDataPath } from '../../../quirky-profiles/profile-storage-paths'
import {
  AgentWorkerClaimRefused,
  AgentWorkerClaims,
  type AgentWorkerClaim
} from '../../agent-worker-claims'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { defineMethod, type RpcContext } from '../core'
import { rpcCallerOperationKey, type RpcCallerIdentity } from '../rpc-caller-identity'

const claimsByRuntime = new WeakMap<QuirkyRuntimeService, AgentWorkerClaims>()

/** This host's launch and claim records, kept beside its profile data so a restart keeps them. */
export function agentWorkerClaims(runtime: QuirkyRuntimeService): AgentWorkerClaims {
  let claims = claimsByRuntime.get(runtime)
  if (claims === undefined) {
    claims = new AgentWorkerClaims(join(getProfileUserDataPath(), 'agent-worker-claims.json'))
    claimsByRuntime.set(runtime, claims)
  }
  return claims
}

/**
 * Whose launch this is. Every avatar session shares one launch-ledger key, so claims name the
 * session itself: one bot can never claim another's worker. A paired host sees only the desktop
 * device, which may carry several bots, so there the launch's bound proof names the claimant.
 */
function workerCallerKey(caller: RpcCallerIdentity): string {
  return caller.kind === 'avatar' ? `avatar:${caller.sessionId}` : rpcCallerOperationKey(caller)
}

function callerKey(context: Pick<RpcContext, 'caller'>): string {
  if (!context.caller) {
    throw new AgentWorkerClaimRefused('wrong-caller')
  }
  return workerCallerKey(context.caller)
}

/** Only an in-process avatar session is told apart by the host itself; any other caller binds. */
function mustBindLaunch(context: Pick<RpcContext, 'caller'>): boolean {
  return context.caller?.kind !== 'avatar'
}

/** Plays a host from before launch proofs in e2e: it drops `workerOrigin` and echoes nothing. */
function ignoresWorkerOrigin(): boolean {
  return process.env.QUIRKY_E2E_OLDER_WORKER_LAUNCH_HOST === '1'
}

/**
 * Records a worker `agent.launch` started here, so only the caller that asked, holding the proof
 * the launch was bound to, may claim it. The result echoes the origin only once it is recorded.
 */
export function noteAgentWorkerLaunch(
  context: Pick<RpcContext, 'caller' | 'runtime'>,
  result: AgentLaunchResult,
  agent: TuiAgent | null,
  origin: AgentWorkerLaunchOrigin | undefined
): AgentLaunchResult {
  if (!context.caller) {
    return result
  }
  const proofHash = origin === undefined || ignoresWorkerOrigin() ? null : origin.proofHash
  const key = workerCallerKey(context.caller)
  const { outcome } = result
  const bound = agentWorkerClaims(context.runtime).noteLaunch(
    key,
    outcome.kind === 'structured'
      ? { kind: 'structured', sessionId: outcome.sessionId }
      : {
          kind: 'terminal',
          launchHandle: outcome.handle,
          paneKey: outcome.paneKey ?? null,
          worktreeId: result.worktreeId,
          agent
        },
    proofHash
  )
  return bound && proofHash !== null ? { ...result, workerOrigin: { proofHash } } : result
}

function readLease(sessionId: string): BotClaimedLease | 'no-host' {
  const host = getStructuredAgentSessionHost()
  if (host === null) {
    return 'no-host'
  }
  const record = host.deps.store.getRecord(sessionId)
  if (record === null) {
    return null
  }
  const death = record.lease.deathEvidence
  return {
    claimStatus: record.lease.claimStatus,
    runtimeFence: record.lease.runtimeFence,
    death:
      death === null
        ? null
        : {
            kind: death.kind,
            hostClosed: death.hostClosed === true,
            ownerFence: death.ownerFence ?? null
          }
  }
}

const OWNED = new Set(['live', 'reserved'])

/**
 * What this host proves about a claimed worker. Ended means proven: a session record gone, a lease
 * a newer owner took, a death recorded for the claimed lease, or a PTY the controller no longer
 * runs. A release without proof, a disconnected PTY or an unreadable inventory is unverifiable.
 */
async function prove(
  runtime: QuirkyRuntimeService,
  claim: AgentWorkerClaim
): Promise<BotWorkerProbe> {
  if (claim.kind === 'structured' && claim.sessionId !== null) {
    const lease = readLease(claim.sessionId)
    if (lease === 'no-host') {
      return { state: 'unverifiable', reason: 'no-session-host' }
    }
    return claim.runtimeFence === null
      ? { state: 'unverifiable', reason: 'unproven' }
      : claimedLeaseVerdict(claim.runtimeFence, lease)
  }
  if (claim.ptyId === null || claim.incarnationId === null) {
    return { state: 'unverifiable', reason: 'unproven' }
  }
  const verdict = await runtime.proveWorkerPty(claim.ptyId, claim.incarnationId)
  switch (verdict) {
    case 'live':
      return provenAgent(runtime, claim, claim.ptyId)
    case 'exited':
    case 'replaced':
      return { state: 'exited', reason: verdict === 'exited' ? 'pty-exited' : 'replaced' }
    case 'unverifiable':
      return { state: 'unverifiable', reason: 'pty-unproven' }
  }
}

/**
 * A live pane whose launch line ran its agent: the agent in front keeps the worker live, and the
 * bare shell back in front after that is the agent's exit, though the pane itself stays open.
 */
async function provenAgent(
  runtime: QuirkyRuntimeService,
  claim: AgentWorkerClaim,
  ptyId: string
): Promise<BotWorkerProbe> {
  if (claim.agent === null) {
    return { state: 'live', ptyId }
  }
  const foreground = await runtime.readLaunchedAgentForeground(ptyId, claim.agent)
  if (foreground === 'agent' && !claim.agentSeen) {
    agentWorkerClaims(runtime).noteAgentSeen(claim)
  }
  return foreground === 'shell' && claim.agentSeen
    ? { state: 'exited', reason: 'agent-exited' }
    : { state: 'live', ptyId }
}

function refusalReason(error: unknown): string {
  if (error instanceof AgentWorkerClaimRefused) {
    return error.reason
  }
  throw error
}

async function claimWorker(
  runtime: QuirkyRuntimeService,
  context: Pick<RpcContext, 'caller'>,
  params: z.infer<typeof AgentWorkerClaimParams>
): Promise<{ claim: string; ptyId: string | null } | { refused: string }> {
  try {
    const key = callerKey(context)
    const claims = agentWorkerClaims(runtime)
    const owner = { assignmentId: params.assignmentId, attempt: params.attempt }
    const presented = {
      launchProof: params.launchProof ?? null,
      requireBound: mustBindLaunch(context)
    }
    // ownership first, so a caller with no right to the launch learns nothing about its process
    claims.assertClaimable(key, params.worker, presented)
    if (params.worker.kind === 'structured') {
      const lease = readLease(params.worker.sessionId)
      if (lease === null || lease === 'no-host' || !OWNED.has(lease.claimStatus)) {
        return { refused: 'unproven' }
      }
      const claim = claims.claim(
        key,
        params.worker,
        owner,
        {
          runtimeFence: lease.runtimeFence,
          ptyId: null,
          incarnationId: null,
          worktreeId: null,
          agentSeen: false
        },
        presented
      )
      return { claim, ptyId: null }
    }
    const handle = runtime.handles.get(params.worker.launchHandle)
    const ptyId = handle?.ptyId ?? null
    const incarnationId = ptyId === null ? null : runtime.currentPtyIncarnation(ptyId)
    if (
      handle === undefined ||
      ptyId === null ||
      incarnationId === null ||
      (await runtime.proveWorkerPty(ptyId, incarnationId)) !== 'live'
    ) {
      return { refused: 'unproven' }
    }
    const launch = { kind: 'terminal' as const, launchHandle: params.worker.launchHandle }
    const agent = claims.launchedAgent(launch)
    const agentSeen =
      agent !== null && (await runtime.readLaunchedAgentForeground(ptyId, agent)) === 'agent'
    const claim = claims.claim(
      key,
      launch,
      owner,
      { runtimeFence: null, ptyId, incarnationId, worktreeId: handle.worktreeId, agentSeen },
      presented
    )
    return { claim, ptyId }
  } catch (error) {
    return { refused: refusalReason(error) }
  }
}

function authorized(
  runtime: QuirkyRuntimeService,
  context: Pick<RpcContext, 'caller'>,
  params: z.infer<typeof AgentWorkerControlParams>
): AgentWorkerClaim {
  return agentWorkerClaims(runtime).authorize(callerKey(context), params.claim, {
    assignmentId: params.assignmentId,
    attempt: params.attempt
  })
}

async function workerState(
  runtime: QuirkyRuntimeService,
  context: Pick<RpcContext, 'caller'>,
  params: z.infer<typeof AgentWorkerControlParams>
): Promise<BotWorkerProbe> {
  let claim: AgentWorkerClaim
  try {
    claim = authorized(runtime, context, params)
  } catch (error) {
    return { state: 'unverifiable', reason: refusalReason(error) }
  }
  const verdict = await prove(runtime, claim)
  if (verdict.state === 'exited') {
    agentWorkerClaims(runtime).retire(claim)
  }
  return verdict
}

/**
 * Stops the one process the claim proved, checked again inside the stop: a session's close admits
 * only the claimed lease generation, and a terminal's exact stop only the claimed PTY incarnation,
 * so every other pane and chat keeps running. Anything unproven is refused, never approximated.
 */
async function stopWorker(
  runtime: QuirkyRuntimeService,
  context: Pick<RpcContext, 'caller'>,
  params: z.infer<typeof AgentWorkerControlParams>
): Promise<BotWorkerStopOutcome> {
  let claim: AgentWorkerClaim
  try {
    claim = authorized(runtime, context, params)
  } catch (error) {
    return { state: 'refused', reason: refusalReason(error) }
  }
  const claims = agentWorkerClaims(runtime)
  const verdict = await prove(runtime, claim)
  if (verdict.state === 'exited') {
    claims.retire(claim)
    return { state: 'exited', reason: verdict.reason }
  }
  if (verdict.state === 'unverifiable') {
    return { state: 'refused', reason: verdict.reason }
  }
  if (claim.kind === 'structured' && claim.sessionId !== null) {
    const host = getStructuredAgentSessionHost()
    const sessionId = claim.sessionId
    let admitted = false
    await host?.close(sessionId, 'evict', () => {
      const lease = readLease(sessionId)
      admitted =
        lease !== null &&
        lease !== 'no-host' &&
        lease.runtimeFence === claim.runtimeFence &&
        OWNED.has(lease.claimStatus)
      return admitted
    })
    if (!admitted) {
      return { state: 'refused', reason: 'replaced' }
    }
    claims.retire(claim)
    return { state: 'stopped' }
  }
  if (claim.ptyId === null || claim.incarnationId === null || claim.worktreeId === null) {
    return { state: 'refused', reason: 'unproven' }
  }
  try {
    const stopped = await runtime.stopExactTerminalsForWorktree(
      `id:${claim.worktreeId}`,
      [claim.ptyId],
      { targetOnly: true, expectedIncarnationId: claim.incarnationId }
    )
    if (!stopped.stoppedPtyIds.includes(claim.ptyId)) {
      return { state: 'refused', reason: 'terminal_exact_stop_failed' }
    }
  } catch (error) {
    return { state: 'refused', reason: error instanceof Error ? error.message : 'stop failed' }
  }
  claims.retire(claim)
  return { state: 'stopped' }
}

/** Assignment upkeep claims, reads and stops the workers bots launched, here or on a paired host. */
export const AGENT_WORKER_METHODS = [
  defineMethod({
    name: 'agent.workerClaim',
    permission: 'workspace',
    params: AgentWorkerClaimParams,
    handler: (params, context) => claimWorker(context.runtime, context, params)
  }),
  defineMethod({
    name: 'agent.workerState',
    permission: 'workspace',
    params: AgentWorkerControlParams,
    handler: (params, context): Promise<BotWorkerProbe> =>
      workerState(context.runtime, context, params)
  }),
  defineMethod({
    name: 'agent.workerStop',
    permission: 'workspace',
    params: AgentWorkerControlParams,
    handler: (params, context): Promise<BotWorkerStopOutcome> =>
      stopWorker(context.runtime, context, params)
  })
]
