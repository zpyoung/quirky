import type { MessageRow, MessageType, OrchestrationDb } from '../../../../orchestration/db'
import type { MailboxDeliveryBatch } from '../../../../orchestration/db/messages/role-mailbox-delivery'
import type { QuirkyRuntimeService } from '../../../../quirky-runtime'
import type { RpcContext } from '../../../core'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { formatMessageBanner } from '../../../../orchestration/formatter'
import { deliveryReceipt, exposeMessages, handsOverBatch } from './mailbox-message-receipt'
import { interruptedAcknowledgedCheck } from '../routing'
import { routeAllMailboxPages } from '../schemas'
import { resolveRunScope } from '../runs/run-scope'
import type { CheckParams } from '../schemas'
import type { z } from 'zod'
import type { OrchestrationSessionCaller } from '../../../../orchestration/orchestration-caller-identity'
import { checkRunPendingMail } from './check-run-pending-mail'
import { FEDERATION_RELAY_WAIT_REARM_MS } from '../../../../orchestration/federation-relay-scheduler'

type CheckParamsInput = z.infer<typeof CheckParams>

export async function checkRunMailbox(args: {
  params: CheckParamsInput
  runtime: QuirkyRuntimeService
  db: OrchestrationDb
  handle: string
  paneKey: string | undefined
  callerSession: OrchestrationSessionCaller | undefined
  typeFilter: MessageType[] | undefined
  signal: AbortSignal | undefined
  legacyCoordinatorRunId: string | undefined
  revalidateLegacyCoordinator: (() => string) | undefined
  orchestrationCompatibilityEvidence: RpcContext['orchestrationCompatibilityEvidence']
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
  acknowledgeOnly: boolean
  /** Internal ledger consumers commit outside SQLite and must leave their batch replayable. */
  holdDeliveryUntilAcknowledged?: boolean
}): Promise<unknown> {
  const {
    params,
    runtime,
    db,
    handle,
    paneKey,
    callerSession,
    typeFilter,
    signal,
    legacyCoordinatorRunId,
    revalidateLegacyCoordinator,
    orchestrationCompatibilityEvidence
  } = args
  const routeDirectSnapshot = async (
    runId: string,
    directHandle: string,
    routePage: (throughSequence: number) => { routedCount: number; hasMore: boolean }
  ): Promise<void> => {
    const throughSequence = db.getLatestUnreadDirectMessageSequenceForRun(runId, directHandle)
    if (throughSequence !== undefined) {
      await routeAllMailboxPages(() => routePage(throughSequence), signal)
    }
  }
  const run = resolveRunScope(runtime, {
    runId: params.run,
    callerTerminalHandle: handle,
    callerPaneKey: paneKey,
    callerSession,
    requireCurrentConsumer: true,
    legacyCoordinatorRunId,
    callerEvidence: orchestrationCompatibilityEvidence
  })
  const generation = run.consumer_generation
  const address = `run:${run.id}`
  runtime.ensureOrchestrationFederationRelay(run.id)
  await routeDirectSnapshot(run.id, handle, (throughSequence) =>
    db.routeUnreadDirectMessagesToRunMailbox(run.id, handle, throughSequence)
  )
  const coordinatorHandle = run.coordinator_handle
  if (coordinatorHandle && coordinatorHandle !== handle) {
    await routeDirectSnapshot(run.id, coordinatorHandle, (throughSequence) =>
      db.routeUnreadDirectMessagesToRunMailbox(run.id, coordinatorHandle, throughSequence)
    )
  }
  const revalidateConsumer = (): void => {
    revalidateLegacyCoordinator?.()
    const currentRun = resolveRunScope(runtime, {
      runId: run.id,
      callerTerminalHandle: handle,
      callerPaneKey: paneKey,
      callerSession,
      requireCurrentConsumer: true,
      legacyCoordinatorRunId,
      callerEvidence: orchestrationCompatibilityEvidence
    })
    if (currentRun.consumer_generation !== generation) {
      throw new OrchestrationError(
        'consumer_fenced',
        'This mailbox consumer was replaced while routing pending mail.'
      )
    }
  }
  revalidateConsumer()

  const pending = await checkRunPendingMail({ ...args, run, revalidateConsumer })
  if (handsOverBatch(pending.result)) {
    return pending.result
  }
  try {
    revalidateConsumer()
  } catch (error) {
    if (pending.acknowledged) {
      return interruptedAcknowledgedCheck(run.id, pending.acknowledged, 'consumer_fenced')
    }
    throw error
  }
  if (pending.result) {
    return pending.result
  }
  const acknowledged = pending.acknowledged
  if (params.all || (params.unread === false && !params.peek)) {
    const messages = db.getRunMailboxHistory(run.id, 100, typeFilter)
    const result = {
      messages: exposeMessages(messages),
      count: messages.length,
      acknowledged: acknowledged ?? null
    }
    if (params.format || params.inject) {
      return {
        ...result,
        formatted: messages.map(formatMessageBanner).join('\n\n'),
        runId: run.id
      }
    }
    return { ...result, runId: run.id }
  }

  const peekResult = (messages: MessageRow[]) => ({
    runId: run.id,
    messages: exposeMessages(messages),
    count: messages.length,
    acknowledged: acknowledged ?? null,
    ...(params.format || params.inject
      ? { formatted: messages.map(formatMessageBanner).join('\n\n') }
      : {})
  })
  const readPeek = () => db.getUnreadRunMailbox(run.id, 100, typeFilter)
  const result = (batch: MailboxDeliveryBatch | undefined) =>
    deliveryReceipt(
      { runId: run.id },
      batch,
      acknowledged,
      params.format === true || params.inject === true
    )
  let recorded: ReturnType<typeof result> | undefined
  const takeDelivery = (wakeTypes?: MessageType[]) => {
    if (signal?.aborted) {
      return undefined
    }
    const selection = { runId: run.id, consumerGeneration: generation, wakeTypes }
    if (args.holdDeliveryUntilAcknowledged) {
      return db.getOrCreateRunDelivery(selection)
    }
    return db.takeRunDelivery({
      ...selection,
      recordTaken: args.recordMutationReceipt
        ? (taken) => {
            recorded = result(taken)
            args.recordMutationReceipt?.(recorded)
          }
        : undefined
    })
  }
  if (signal?.aborted) {
    return { ...result(undefined), cancelled: true, connectionLost: true }
  }
  if (params.peek) {
    const messages = readPeek()
    if (messages.length > 0 || !params.wait) {
      return peekResult(messages)
    }
  } else {
    const batch = takeDelivery(params.wait ? typeFilter : undefined)
    if (batch || !params.wait) {
      return recorded ?? result(batch)
    }
  }

  const rearm = setInterval(
    () => runtime.ensureOrchestrationFederationRelay(run.id, true),
    FEDERATION_RELAY_WAIT_REARM_MS
  )
  rearm.unref?.()
  const waitResult = await runtime
    .waitForMessage(address, {
      typeFilter: typeFilter as string[] | undefined,
      timeoutMs: params.timeoutMs ?? undefined,
      signal
    })
    .finally(() => clearInterval(rearm))
  try {
    revalidateConsumer()
  } catch (error) {
    if (!acknowledged) {
      throw error
    }
    return interruptedAcknowledgedCheck(run.id, acknowledged, 'consumer_fenced')
  }
  const latestRun = db.getRun(run.id)
  if (!latestRun || latestRun.consumer_generation !== generation) {
    if (acknowledged) {
      return interruptedAcknowledgedCheck(run.id, acknowledged, 'consumer_fenced')
    }
    throw new OrchestrationError(
      'consumer_fenced',
      'This mailbox consumer was replaced while waiting.'
    )
  }
  if (waitResult === 'timed_out' || waitResult === 'cancelled' || signal?.aborted) {
    const ended = {
      timedOut: waitResult === 'timed_out',
      cancelled: waitResult === 'cancelled' || signal?.aborted === true,
      connectionLost: signal?.aborted === true
    }
    return params.peek ? { ...peekResult([]), ...ended } : { ...result(undefined), ...ended }
  }
  if (params.peek) {
    return { ...peekResult(readPeek()), timedOut: false, cancelled: false, connectionLost: false }
  }
  const batch = waitResult.share(`${address}:${generation}`, () => takeDelivery(typeFilter))
  const receipt = recorded ?? result(batch)
  if (batch && !recorded) {
    args.recordMutationReceipt?.(receipt)
  }
  return receipt
}
