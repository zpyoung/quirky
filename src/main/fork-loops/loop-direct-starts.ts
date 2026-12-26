import type { AgentLaunchResult } from '../../shared/agent-launch-intent'
import { isStructuredWorkerHandle } from '../../shared/structured-worker-handle'
import { chatAssigneeSessionId } from '../runtime/orchestration/chat-assignee'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { RpcContext } from '../runtime/rpc/core'
import { findLoopNestedWork } from '../runtime/rpc/methods/fork-loops/service-binding'
import { resolveStructuredWorkerIdentity } from '../runtime/structured-worker-authority'
import { nestedCallerOf } from './loop-nested-work'
import type { NestedAddress, NestedRun } from './loop-nested-start'
import { loopStartRefused, LoopStartUnknownError } from './loop-start-refusals'

type DirectStart = {
  /** Repeating a request with the same ID never charges a second agent. */
  launchId: string
  agent: string
  model: string | null
  /** The terminal of an agent that gets more to do. Only one that a loop already pays for counts. */
  reuses?: string
}

export function terminalAddress(
  runtime: QuirkyRuntimeService,
  handle: string,
  workspaceId: string
): NestedAddress {
  const chat = isStructuredWorkerHandle(handle)
    ? resolveStructuredWorkerIdentity(handle, runtime.getOrchestrationDb())?.sessionId
    : chatAssigneeSessionId(handle)
  return {
    surface: chat ? 'chat' : 'terminal',
    sessionId: chat ?? handle,
    handle,
    paneKey: chat ? null : runtime.getTerminalPaneKey(handle),
    workspaceId,
    startedAt: new Date().toISOString()
  }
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
  if (cause.problem) {
    throw loopStartRefused(cause.problem)
  }
  const admission = await loops
    .begin({
      origin: { kind: 'direct', launchId },
      agent,
      model,
      cause: reuses ? { ...cause, payer: null } : cause,
      ...(reuses ? { continues: terminalAddress(context.runtime, reuses, '') } : {})
    })
    .catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : String(error)
      throw error instanceof LoopStartUnknownError
        ? error
        : loopStartRefused(`Loops can't record this start: ${detail}`)
    })
  if (admission.status === 'refused') {
    throw loopStartRefused(admission.reason)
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
