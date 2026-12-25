import { randomUUID } from 'node:crypto'
import { chargeDirectStart, noteStarted } from '../../../../../fork-loops/loop-direct-starts'
import type { NestedAddress } from '../../../../../fork-loops/loop-nested-work-store'
import { chatAssigneeSessionId } from '../../../../orchestration/chat-assignee'
import type { OrchestrationDb } from '../../../../orchestration/db'
import type { QuirkyRuntimeService } from '../../../../quirky-runtime'
import type { RpcContext } from '../../../core'
import { resolveStructuredWorkerForDispatch } from '../../orchestration-structured-worker-lifecycle'
import type { startLocalWorker } from './local-worker-start'
import type { WorkerStartInput } from './worker-start-schema'

function terminalAddress(
  runtime: QuirkyRuntimeService,
  handle: string,
  workspaceId: string
): NestedAddress {
  const chat = chatAssigneeSessionId(handle)
  return {
    surface: chat ? 'chat' : 'terminal',
    sessionId: chat ?? handle,
    handle,
    paneKey: chat ? null : runtime.getTerminalPaneKey(handle),
    workspaceId,
    startedAt: new Date().toISOString()
  }
}

/** Where the worker of a Dispatch runs, also after a failed start; null when it never got a place. */
function workerAddress(
  runtime: QuirkyRuntimeService,
  db: OrchestrationDb,
  dispatchId: string
): NestedAddress | null {
  const worker = db.getWorkerDispatch(dispatchId)
  const handle =
    worker?.agent_terminal_handle ??
    db.getWorkerTerminalResourceByOwner(dispatchId)?.terminal_handle
  if (!handle || !worker?.worktree_id) {
    return null
  }
  const chat = resolveStructuredWorkerForDispatch(db, dispatchId)
  return chat
    ? {
        surface: 'chat',
        sessionId: chat.sessionId,
        handle,
        paneKey: null,
        workspaceId: worker.worktree_id,
        startedAt: new Date().toISOString()
      }
    : terminalAddress(runtime, handle, worker.worktree_id)
}

/** Asks the loop of the agent that wants a worker, and charges the loop for the worker. */
export async function chargeWorkerStart(
  context: RpcContext,
  db: OrchestrationDb,
  { agent, model, terminal }: Pick<WorkerStartInput, 'agent' | 'model' | 'terminal'>
): Promise<
  (start: typeof startLocalWorker, args: Parameters<typeof startLocalWorker>[0]) => Promise<unknown>
> {
  const { runtime, orchestrationMutation } = context
  const charge = await chargeDirectStart(context, {
    launchId: orchestrationMutation?.requestId ?? randomUUID(),
    agent: agent ?? 'unknown',
    model: model ?? null,
    ...(terminal ? { reuses: terminalAddress(runtime, terminal, '') } : {})
  })
  return async (start, args) => {
    if (!charge) {
      return start(args)
    }
    let dispatchId: string | null = null
    try {
      return await start({
        ...args,
        onDispatchCreated: (id) => {
          dispatchId = id
        }
      })
    } finally {
      const address = dispatchId && workerAddress(runtime, db, dispatchId)
      if (address) {
        noteStarted(charge, address)
      } else if (dispatchId && db.getWorkerDispatch(dispatchId)?.state !== 'failed') {
        charge.lost()
      } else {
        charge.notStarted()
      }
    }
  }
}
