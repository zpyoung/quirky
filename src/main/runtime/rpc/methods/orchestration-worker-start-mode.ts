/**
 * `orchestration.workerStart`'s view of the shared launch-mode decision.
 *
 * The decision itself lives in `main/agent-launch/agent-launch-mode`, which every launch surface
 * shares — a worker is not a special kind of launch, it is the same launch with a dispatch
 * attached. All this module contributes is the noun orchestration puts in its receipts ("worker")
 * and the `--terminal` wording, so a dispatch receipt reads the way it always has.
 */

import {
  decideAgentLaunchMode,
  refuseUnsupportedChatLaunch,
  resolveAgentLaunchModeOnHost,
  type AgentLaunchMode,
  type AgentLaunchModeReason,
  type AgentLaunchModeReceipt,
  type AgentLaunchModeVocabulary
} from '../../../agent-launch/agent-launch-mode'
import type { AgentLaunchSurface } from '../../../../shared/agent-launch-surface'
import type { StructuredAgentId } from '../../../../shared/agent-session-provider-handle'
import { canonicalPiBoltAgentId } from '../../../../shared/rpc-contract/orchestration-worker-start-params'
import type { QuirkyRuntimeService } from '../../quirky-runtime'

export type WorkerStartMode = AgentLaunchMode
export type WorkerStartModeReason = AgentLaunchModeReason
export type WorkerStartModeReceipt = AgentLaunchModeReceipt

/** Orchestration's receipts are read next to dispatch records, so they name the worker and the
 *  flag that reused a terminal. Pinned here because the exact strings are asserted. */
export const WORKER_START_VOCABULARY: AgentLaunchModeVocabulary = {
  structured: 'a structured chat session worker',
  terminal: 'a terminal agent worker',
  detailOverrides: {
    remote_execution_host: 'this worker runs on a remote execution host',
    reused_terminal: '--terminal reuses a running terminal agent'
  }
}

/** The placement options that exist only on `worker-start`. `worktree`, `model` and `effort` are
 *  listed but no longer read: a structured worker honours all three, and naming them here keeps
 *  the set of options this decision has considered visible. */
type WorkerStartModePlacement = {
  agent?: string
  on?: string
  terminal?: string
  worktree?: string
  model?: string
  effort?: string
  /** `chat` is the only way a worker becomes a chat; without it the worker is a terminal agent. */
  surface?: AgentLaunchSurface
}

/**
 * Canonical Pi-Bolt names a chat directly under either spelling (`pi-bolt` or its registered
 * id), so the adapter reads it as the registered id with `surface: 'chat'` unless the caller
 * asked for a terminal outright — which the shared decision then refuses for a plugin agent
 * rather than downgrading. Every other agent reaches the shared decision unchanged.
 *
 * @throws AgentLaunchSurfaceUnavailableError for a chat worker this host cannot start.
 */
export function decideWorkerStartMode(args: {
  params: WorkerStartModePlacement
}): WorkerStartModeReceipt {
  const { surface, ...placement } = args.params
  const piBoltAgent = canonicalPiBoltAgentId(placement.agent)
  return decideAgentLaunchMode({
    placement: piBoltAgent ? { ...placement, agent: piBoltAgent } : placement,
    ...(piBoltAgent ? { surface: surface ?? 'chat' } : surface ? { surface } : {}),
    vocabulary: WORKER_START_VOCABULARY
  })
}

export async function resolveWorkerStartModeOnHost(
  runtime: Pick<QuirkyRuntimeService, 'getStructuredAgentSessionCreateSupport'>,
  mode: WorkerStartModeReceipt,
  worktreeId: string | undefined,
  agent: StructuredAgentId | undefined
): Promise<WorkerStartModeReceipt> {
  return resolveAgentLaunchModeOnHost(runtime, mode, worktreeId, agent, WORKER_START_VOCABULARY)
}

export function refuseUnsupportedWorkerChat(
  receipt: WorkerStartModeReceipt,
  support: { supported: boolean; reason?: 'agent' | 'remote' | 'wsl' } | null
): WorkerStartModeReceipt {
  return refuseUnsupportedChatLaunch(receipt, support, WORKER_START_VOCABULARY)
}
