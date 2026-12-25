import type { AgentLaunchResult } from '../../shared/agent-launch-intent'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import type { RpcContext } from '../runtime/rpc/core'
import { findLoopNestedWork } from '../runtime/rpc/methods/fork-loops/service-binding'
import { nestedCallerOf, type NestedRun } from './loop-nested-work'
import type { NestedAddress } from './loop-nested-work-store'

type DirectStart = {
  /** Repeating a request with the same ID never charges a second agent. */
  launchId: string
  agent: string
  model: string | null
  /** The terminal of an agent that gets more to do. Only one that a loop already pays for counts. */
  reuses?: NestedAddress
}

/** The loop that pays for an agent its own agents start with a command. Null when nobody has to. */
export async function chargeDirectStart(
  context: Parameters<typeof nestedCallerOf>[0] & Pick<RpcContext, 'runtime'>,
  { launchId, agent, model, reuses }: DirectStart
): Promise<NestedRun | null> {
  const loops = findLoopNestedWork(context.runtime)
  if (!loops) {
    return null
  }
  const cause = loops.causeOf(nestedCallerOf(context))
  const admission = await loops.begin({
    origin: { kind: 'direct', launchId },
    agent,
    model,
    cause: reuses ? { ...cause, payer: null } : cause,
    ...(reuses ? { continues: reuses } : {})
  })
  if (admission.status === 'refused') {
    throw new OrchestrationError('loop_start_refused', admission.reason, { effectsApplied: false })
  }
  return admission.status === 'paid' ? admission.run : null
}

export function launchedAddress({
  outcome,
  worktreeId
}: Pick<AgentLaunchResult, 'outcome' | 'worktreeId'>): NestedAddress {
  const isChat = outcome.kind === 'structured'
  return {
    surface: isChat ? 'chat' : 'terminal',
    sessionId: isChat ? outcome.sessionId : outcome.handle,
    handle: outcome.handle,
    paneKey: isChat ? null : (outcome.paneKey ?? null),
    workspaceId: worktreeId,
    startedAt: new Date().toISOString()
  }
}

/** The agent runs whatever the records say, so a failed write only leaves its cost unknown. */
export function noteStarted(run: NestedRun, address: NestedAddress): void {
  run.started(address).catch((error: unknown) => {
    console.warn('[loops] could not record a started agent:', error)
    run.lost()
  })
}
