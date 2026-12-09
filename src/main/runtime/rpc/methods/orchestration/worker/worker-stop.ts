import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { defineMethod } from '../../../core'
import { describeUnconfirmedAgentStop } from '../../../../../../shared/pty-liveness-verdict'
import {
  ORCHESTRATION_WORKER_KEEP_OPEN_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_STOP_VERDICT_RUNTIME_CAPABILITY
} from '../../../../../../shared/protocol-version'
import type { RuntimeStatus } from '../../../../../../shared/runtime-types'
import type { FederatedDispatchRow } from '../../../../orchestration/types'
import type { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { inspectWorkerTerminal, resolvePinnedFederatedServer } from './worker-observation'
import { refuseFederatedStopWhileKeptOpen } from './worker-keep-open'
import { archiveWorkerOutputBeforeStop } from './worker-stop-archive'
import {
  resolveStructuredWorkerForDispatch,
  stopStructuredWorker
} from '../../orchestration-structured-worker-lifecycle'
import { isStructuredWorkerHandle } from '../../../../../../shared/structured-worker-handle'
import { WorkerDispatchParams } from '../../../../../../shared/rpc-contract/orchestration-worker-stop-params'
import type { WorkerStartMutation } from './worker-start-mutation'

export const ORCHESTRATION_WORKER_STOP_METHODS = [
  defineMethod({
    name: 'orchestration.workerStop',
    permission: 'workspace',
    params: WorkerDispatchParams,
    handler: (params, { runtime, orchestrationMutation }) =>
      stopWorker(runtime, params.dispatch, orchestrationMutation)
  })
]

export async function stopWorker(
  runtime: QuirkyRuntimeService,
  dispatchId: string,
  orchestrationMutation?: WorkerStartMutation
) {
  return dedupeWorkerStop(runtime, dispatchId, async () => {
    const db = runtime.getOrchestrationDb()
    const federated = db.getFederatedDispatch(dispatchId)
    if (federated) {
      return stopFederatedWorker(runtime, federated, orchestrationMutation)
    }
    const receipt = await stopLocalWorker(runtime, { dispatch: dispatchId })
    if (!['stopped', 'stop_unknown'].includes(receipt.state) || !db.getWorkerDispatch(dispatchId)) {
      return receipt
    }
    const helpers = await Promise.all(
      db.listHelperDispatchIds(dispatchId).map(async (id) => {
        const worker = db.getWorkerDispatch(id)
        if (
          !worker ||
          !['ready', 'start_unknown', 'stopping', 'stop_unknown'].includes(worker.state)
        ) {
          return null
        }
        try {
          return await stopWorker(runtime, id)
        } catch (error) {
          return {
            dispatchId: id,
            state: 'unchanged',
            lastError: error instanceof Error ? error.message : String(error)
          }
        }
      })
    )
    return { ...receipt, helpers: helpers.filter((helper) => helper !== null) }
  })
}

async function stopFederatedWorker(
  runtime: QuirkyRuntimeService,
  federated: FederatedDispatchRow,
  orchestrationMutation?: WorkerStartMutation
) {
  const params = { dispatch: federated.dispatch_id }
  const db = runtime.getOrchestrationDb()
  if (!orchestrationMutation) {
    throw new OrchestrationError(
      'invalid_argument',
      'Remote worker-stop requires a durable retry request.'
    )
  }
  const server = resolvePinnedFederatedServer(runtime, federated)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get returns RuntimeStatus across supported protocol versions.
  const status = (await runtime.callOrchestrationWorkerServer(
    server.environmentId,
    'status.get',
    undefined,
    30_000,
    undefined,
    { expectedEnvironmentPairingRevision: server.pairingRevision }
  )) as RuntimeStatus
  if (status.capabilities?.includes(ORCHESTRATION_WORKER_KEEP_OPEN_RUNTIME_CAPABILITY)) {
    await refuseFederatedStopWhileKeptOpen(runtime, federated, server)
  }
  const begun = db.beginWorkerStop(params.dispatch, runtime.getRuntimeId())
  if (begun.disposition === 'already_settled') {
    return settledReceipt(params.dispatch, begun.worker.state)
  }
  if (!status.capabilities?.includes(ORCHESTRATION_WORKER_STOP_VERDICT_RUNTIME_CAPABILITY)) {
    return unknownReceipt(
      params.dispatch,
      db.markWorkerStopUnknown(
        params.dispatch,
        `Connected server ${server.name} cannot prove the worker stop outcome.`
      ),
      'none'
    )
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only peers advertising the stop-verdict contract reach this typed receipt.
    const remote = (await runtime.callOrchestrationWorkerServer(
      server.environmentId,
      'orchestration.federationStop',
      { dispatchId: params.dispatch },
      30_000,
      { orchestrationRequestId: orchestrationMutation.requestId },
      { expectedEnvironmentPairingRevision: server.pairingRevision }
    )) as RemoteStopReceipt
    if (remote.state === 'stopped') {
      const worker = db.reconcileFederatedWorkerStop(params.dispatch)
      return {
        dispatchId: params.dispatch,
        state: worker.state,
        alreadySettled: remote.alreadySettled,
        processAction: remote.processAction,
        close: remote.close
      }
    }
    if (remote.state === 'succeeded' || remote.state === 'failed') {
      db.resumeFederatedWorkerForTerminalRelay(params.dispatch)
      await runtime
        .syncOrchestrationFederatedDispatchAfterCurrent(params.dispatch)
        .catch(() => undefined)
      return {
        dispatchId: params.dispatch,
        state: db.getWorkerDispatch(params.dispatch)?.state ?? remote.state,
        alreadySettled: true,
        processAction: 'none'
      }
    }
    return unknownReceipt(
      params.dispatch,
      db.markWorkerStopUnknown(
        params.dispatch,
        remote.lastError ?? `The worker server returned ${remote.state}.`
      ),
      remote.processAction
    )
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return unknownReceipt(
      params.dispatch,
      db.markWorkerStopUnknown(params.dispatch, reason),
      'unknown'
    )
  }
}

async function stopLocalWorker(runtime: QuirkyRuntimeService, params: { dispatch: string }) {
  const db = runtime.getOrchestrationDb()

  const begun = db.beginWorkerStop(params.dispatch, runtime.getRuntimeId())
  if (begun.disposition === 'already_settled') {
    return settledReceipt(params.dispatch, begun.worker.state)
  }
  if (begun.disposition === 'context_only') {
    if (!begun.alreadySettled) {
      runtime.notifyMessageArrived(`dispatch:${params.dispatch}`, 'status')
    }
    return {
      dispatchId: params.dispatch,
      state: begun.state,
      alreadySettled: begun.alreadySettled,
      processAction: 'none' as const,
      warning: contextOnlyStopWarning(begun)
    }
  }
  const handle = begun.worker.agent_terminal_handle
  if (!handle) {
    return unknownReceipt(
      params.dispatch,
      db.markWorkerStopUnknown(params.dispatch, 'The Dispatch has no recorded agent terminal.'),
      'unknown'
    )
  }
  if (isStructuredWorkerHandle(handle)) {
    // The same install release performs, for the same reason: after a restart nothing has
    // installed the structured host, and both the observation below and the close read it.
    // Without this a restarted worker answers `unknown` forever and can never be stopped.
    await runtime.ensureStructuredAgentSessionHost().catch((error: unknown) => {
      console.warn('[orchestration] structured host install failed before stop', handle, error)
    })
  }
  const observation = await inspectWorkerTerminal(runtime, db, params.dispatch)
  const liveHandle = observation.terminalHandle ?? handle
  // The host exit can settle this stop while terminal inspection is awaiting inventory.
  if (db.getWorkerDispatch(params.dispatch)?.state === 'stopped') {
    runtime.notifyMessageArrived(`dispatch:${params.dispatch}`, 'status')
    return {
      dispatchId: params.dispatch,
      state: 'stopped',
      alreadySettled: false,
      processAction: 'none'
    }
  }
  if (
    !isStructuredWorkerHandle(handle) &&
    ['exited', 'missing', 'unattached'].includes(observation.status)
  ) {
    const owner = db.getWorkerTerminalResourceByOwner(params.dispatch)
    const incarnation = owner?.process_incarnation
    if (
      owner?.ownership_state === 'owned' &&
      incarnation &&
      ((observation.exact && observation.status === 'exited') ||
        (await runtime.inspectTerminalProcessIncarnationLiveness(incarnation, owner.host_scope)) ===
          'exited')
    ) {
      const stopped =
        db.getWorkerDispatch(params.dispatch)?.state === 'stopped'
          ? db.getWorkerDispatch(params.dispatch)
          : db.settleWorkerStop(params.dispatch)
      runtime.notifyMessageArrived(`dispatch:${params.dispatch}`, 'status')
      return {
        ...settledReceipt(params.dispatch, stopped?.state ?? 'stopped'),
        alreadySettled: false
      }
    }
  }
  // Why `unverifiable` still proceeds: losing contact is a reason to report
  // the outcome honestly, never a reason to stop trying to stop the worker.
  // Why a structured worker's `exited` also proceeds: it is not final — the worker is still
  // addressable and the next mail or typed message restarts it (a crashed agent's chat, or
  // an old session mid-`/clear` before its successor exists). Its stop closes and hides
  // whichever session runs it, as for a live structured worker.
  if (
    !observation.exact ||
    (observation.status !== 'live' &&
      observation.status !== 'unverifiable' &&
      !isStructuredWorkerHandle(handle))
  ) {
    return unknownReceipt(
      params.dispatch,
      db.markWorkerStopUnknown(
        params.dispatch,
        `The recorded worker process is ${observation.status}; no terminal was closed.`
      ),
      'none'
    )
  }
  const resource = db.getWorkerTerminalResourceByOwner(params.dispatch)
  if (!resource || resource.ownership_state !== 'owned') {
    const ownership = resource?.ownership_state ?? 'unproven'
    return unknownReceipt(
      params.dispatch,
      db.markWorkerStopUnknown(
        params.dispatch,
        `The worker terminal is ${ownership}; no terminal was closed.`
      ),
      'none'
    )
  }
  await archiveWorkerOutputBeforeStop({
    runtime,
    db,
    dispatchId: params.dispatch,
    terminalHandle: liveHandle,
    attachedAt: begun.worker.created_at
  })
  if (db.getWorkerDispatch(params.dispatch)?.state === 'stopped') {
    return { ...settledReceipt(params.dispatch, 'stopped'), alreadySettled: false }
  }
  if (
    !db.isDispatchProcessCurrent({
      dispatchId: params.dispatch,
      paneKey: runtime.getTerminalPaneKey(liveHandle),
      processIncarnation: runtime.getTerminalProcessIncarnation(liveHandle)
    })
  ) {
    return unknownReceipt(
      params.dispatch,
      db.markWorkerStopUnknown(params.dispatch, 'The worker process changed before stop.'),
      'none'
    )
  }
  const structured = resolveStructuredWorkerForDispatch(db, params.dispatch)
  if (structured) {
    const stop = await stopStructuredWorker(structured, params.dispatch, runtime)
    if (!stop.stopped) {
      // Close is retried by the host; only a proven exit may settle the dispatch. And when no
      // close was issued at all — no host in this runtime generation — the receipt says so
      // rather than crediting this runtime with a terminal it never touched.
      return unknownReceipt(
        params.dispatch,
        db.markWorkerStopUnknown(params.dispatch, stop.reason ?? 'The close was not proven.'),
        stop.closeAttempted ? 'closed_agent_terminal' : 'none'
      )
    }
    const stopped = db.settleWorkerStop(params.dispatch)
    runtime.notifyMessageArrived(`dispatch:${params.dispatch}`, 'status')
    return {
      dispatchId: params.dispatch,
      state: stopped.state,
      alreadySettled: false,
      processAction: 'closed_agent_terminal'
    }
  }
  const closed = await runtime
    .closeTerminal(liveHandle)
    .then((close) => ({ close }) as const)
    .catch(
      (error: unknown) =>
        ({ error: error instanceof Error ? error.message : String(error) }) as const
    )
  // The process exit can land mid-close and settle the stop from the exit path; that exit
  // is this stop's proof of success, so do not re-settle it or report it as unknown.
  if (db.getWorkerDispatch(params.dispatch)?.state !== 'stopped') {
    if ('error' in closed) {
      return unknownReceipt(
        params.dispatch,
        db.markWorkerStopUnknown(params.dispatch, closed.error),
        'unknown'
      )
    }
    if (!closed.close.ptyKilled) {
      // The tab is retired, but the agent process was never confirmed stopped —
      // settling here is the false success this receipt exists to prevent.
      return unknownReceipt(
        params.dispatch,
        db.markWorkerStopUnknown(params.dispatch, describeUnconfirmedAgentStop(closed.close)),
        'closed_agent_terminal'
      )
    }
    db.settleWorkerStop(params.dispatch)
  }
  runtime.notifyMessageArrived(`dispatch:${params.dispatch}`, 'status')
  return {
    dispatchId: params.dispatch,
    state: db.getWorkerDispatch(params.dispatch)?.state ?? 'stopped',
    alreadySettled: false,
    processAction: 'closed_agent_terminal',
    ...('close' in closed ? { close: closed.close } : {})
  }
}

const activeStopByRuntime = new WeakMap<QuirkyRuntimeService, Map<string, Promise<unknown>>>()

/** Two callers stopping one Dispatch: coalesced so only one of them closes the terminal. Both are
 *  in this runtime and so carry one epoch, which `beginWorkerStop` refuses a second time anyway;
 *  the epoch it does accept belongs to a row a dead runtime stranded, and no caller here holds one. */
function dedupeWorkerStop(
  runtime: QuirkyRuntimeService,
  dispatchId: string,
  stop: () => Promise<unknown>
): Promise<unknown> {
  let active = activeStopByRuntime.get(runtime)
  if (!active) {
    active = new Map()
    activeStopByRuntime.set(runtime, active)
  }
  const inFlight = active.get(dispatchId)
  if (inFlight) {
    return inFlight
  }
  const started: Promise<unknown> = stop().finally(() => {
    if (active.get(dispatchId) === started) {
      active.delete(dispatchId)
    }
  })
  active.set(dispatchId, started)
  return started
}

type RemoteStopReceipt = {
  state: string
  alreadySettled: boolean
  processAction: string
  close?: unknown
  lastError?: string | null
}

function settledReceipt(dispatchId: string, state: string) {
  return { dispatchId, state, alreadySettled: true, processAction: 'none' }
}

function contextOnlyStopWarning(result: {
  state: string
  alreadySettled: boolean
  releasedCurrentTask: boolean
}): string {
  if (result.alreadySettled) {
    return `Dispatch was already ${result.state}; no terminal process changed.`
  }
  return result.releasedCurrentTask
    ? 'The assignment was stopped without closing its unsupervised terminal process.'
    : 'The superseded assignment was stopped without changing the current Task or terminal process.'
}

function unknownReceipt(
  dispatchId: string,
  worker: { state: string; last_error: string | null },
  processAction: string
) {
  return {
    dispatchId,
    state: worker.state,
    alreadySettled: false,
    processAction,
    lastError: worker.last_error
  }
}
