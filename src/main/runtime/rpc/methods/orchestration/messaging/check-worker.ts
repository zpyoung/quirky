import type { MessageRow, MessageType, OrchestrationDb } from '../../../../orchestration/db'
import type { MailboxDeliveryBatch } from '../../../../orchestration/db/messages/role-mailbox-delivery'
import type { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { formatMessageBanner } from '../../../../orchestration/formatter'
import { acknowledgedOnlyReceipt, deliveryReceipt, exposeMessages } from './mailbox-message-receipt'
import { routeAllMailboxPages } from '../schemas'
import { asDispatchFence, callerHoldsDispatchPane, dispatchFenced } from './dispatch-mailbox-fence'
import { interruptedAcknowledgedCheck } from '../routing'
import { currentDispatchAssigneeRun } from './recipient-routing'
import type { CheckParams } from '../schemas'
import type { z } from 'zod'

type CheckParamsInput = z.infer<typeof CheckParams>
type ActiveDispatch = NonNullable<ReturnType<OrchestrationDb['getActiveDispatchForIdentity']>>
type RemoteAttachment = NonNullable<
  ReturnType<OrchestrationDb['findActiveRemoteAttachmentForPane']>
>

export async function checkWorkerMailbox(args: {
  params: CheckParamsInput
  runtime: QuirkyRuntimeService
  db: OrchestrationDb
  handle: string
  paneKey: string | undefined
  typeFilter: MessageType[] | undefined
  signal: AbortSignal | undefined
  activeDispatch: ActiveDispatch | undefined
  remoteAttachment: RemoteAttachment | undefined
  wakeTypes?: MessageType[]
  runAcknowledged?: string
  acknowledgeOnly: boolean
  revalidateConsumer?: () => void
  deferDelivery?: () => boolean
  recordMutationReceipt?: (receipt: unknown) => void
}) {
  const {
    params,
    runtime,
    db,
    handle,
    paneKey,
    typeFilter,
    signal,
    activeDispatch,
    remoteAttachment
  } = args
  const workerMailbox = activeDispatch
    ? {
        dispatchId: activeDispatch.id,
        runId: activeDispatch.run_id,
        generation: activeDispatch.consumer_generation
      }
    : remoteAttachment
      ? {
          dispatchId: remoteAttachment.dispatch_id,
          runId: remoteAttachment.home_run_id,
          generation: remoteAttachment.consumer_generation
        }
      : undefined
  if (!workerMailbox) {
    return undefined
  }
  const deliveryRunId = workerMailbox.runId
  db.requireRun(deliveryRunId)
  const mailboxIdentity = { runId: deliveryRunId, dispatchId: workerMailbox.dispatchId }
  const address = `dispatch:${workerMailbox.dispatchId}`
  // Why: a federated worker host has no dispatch_contexts row, so its generation lives on the
  // remote_dispatch_attachments row instead.
  const readCurrentGeneration = (): number | undefined =>
    activeDispatch
      ? db.getDispatchContextById(workerMailbox.dispatchId)?.consumer_generation
      : db.getRemoteDispatchAttachment(workerMailbox.dispatchId)?.consumer_generation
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
  const revalidateWorkerMailbox = async (): Promise<void> => {
    if (activeDispatch) {
      const current = db.getActiveDispatchForIdentity(handle, paneKey)
      if (current?.id === activeDispatch.id) {
        // Why: a re-attach landing on the awaits above keeps the id but re-points the pane.
        if (callerHoldsDispatchPane(current, paneKey)) {
          return
        }
        throw dispatchFenced()
      }
    } else if (remoteAttachment && paneKey) {
      const current = db.findActiveRemoteAttachmentForPane(paneKey)
      if (
        current?.dispatch_id === remoteAttachment.dispatch_id &&
        db.isRemoteAttachmentProcessCurrent({
          dispatchId: current.dispatch_id,
          paneKey,
          processIncarnation: runtime.getTerminalProcessIncarnation(handle)
        })
      ) {
        return
      }
    }
    const latestDispatch = db.getDispatchContextById(workerMailbox.dispatchId)
    const owningRunId = latestDispatch?.run_id ?? activeDispatch?.run_id ?? workerMailbox.runId
    if (
      owningRunId &&
      (!latestDispatch ||
        (latestDispatch.status !== 'pending' && latestDispatch.status !== 'dispatched'))
    ) {
      const throughSequence = db.getLatestUnreadMessageSequence(address)
      if (throughSequence !== undefined) {
        const routedTypes = new Set<MessageType>()
        const routePage = (): { routedCount: number; hasMore: boolean } => {
          const routed = db.routeUnreadDispatchMailboxToRunMailbox(
            workerMailbox.dispatchId,
            owningRunId,
            throughSequence
          )
          for (const routedType of routed.types) {
            routedTypes.add(routedType)
          }
          return routed
        }
        const notifyRoutedTypes = (): void => {
          for (const routedType of routedTypes) {
            runtime.notifyMessageArrived(`run:${owningRunId}`, routedType)
          }
          routedTypes.clear()
        }
        try {
          await routeAllMailboxPages(routePage, signal)
        } catch (error) {
          notifyRoutedTypes()
          if (error instanceof OrchestrationError && error.code === 'request_aborted') {
            setImmediate(() => {
              void routeAllMailboxPages(routePage)
                .catch(() => undefined)
                .finally(notifyRoutedTypes)
            })
          }
          throw error
        }
        notifyRoutedTypes()
      }
    }
    throw new OrchestrationError(
      'dispatch_inactive',
      `Dispatch ${workerMailbox.dispatchId} is no longer assigned to this worker.`
    )
  }

  if (activeDispatch) {
    await routeDirectSnapshot(activeDispatch.run_id, handle, (throughSequence) =>
      db.routeUnreadDirectMessagesToDispatchMailbox(
        activeDispatch.id,
        activeDispatch.run_id,
        handle,
        throughSequence
      )
    )
    const assigneeHandle = activeDispatch.assignee_handle
    if (assigneeHandle && assigneeHandle !== handle) {
      await routeDirectSnapshot(activeDispatch.run_id, assigneeHandle, (throughSequence) =>
        db.routeUnreadDirectMessagesToDispatchMailbox(
          activeDispatch.id,
          activeDispatch.run_id,
          assigneeHandle,
          throughSequence
        )
      )
    }
  }
  await revalidateWorkerMailbox()
  args.revalidateConsumer?.()
  let acknowledged
  try {
    acknowledged = params.ack
      ? db.acknowledgeMailboxDelivery({
          runId: deliveryRunId,
          mailboxHandle: address,
          consumerGeneration: workerMailbox.generation,
          consumerSource: activeDispatch ? 'dispatch' : 'attachment',
          deliveryId: params.ack
        })
      : undefined
  } catch (error) {
    throw asDispatchFence(error)
  }
  if (acknowledged) {
    args.recordMutationReceipt?.(
      interruptedAcknowledgedCheck(deliveryRunId, acknowledged.delivery.id, 'outcome_unknown')
    )
    if (args.acknowledgeOnly) {
      return acknowledgedOnlyReceipt(mailboxIdentity, acknowledged.delivery.id)
    }
  }
  const acknowledgedId = acknowledged?.delivery.id ?? args.runAcknowledged
  const format = params.format === true || params.inject === true
  const view = (messages: MessageRow[]) => ({
    ...mailboxIdentity,
    messages: exposeMessages(messages),
    count: messages.length,
    acknowledged: acknowledgedId ?? null,
    ...(format ? { formatted: messages.map(formatMessageBanner).join('\n\n') } : {})
  })
  const result = (batch: MailboxDeliveryBatch | undefined) =>
    deliveryReceipt(mailboxIdentity, batch, acknowledgedId, format)
  const readPeek = () => db.getUnreadMessages(address, typeFilter)
  let recorded: ReturnType<typeof result> | undefined
  const takeDelivery = (wakeTypes?: MessageType[]) => {
    if (signal?.aborted || args.deferDelivery?.()) {
      return undefined
    }
    try {
      return db.takeMailboxDelivery({
        runId: deliveryRunId,
        mailboxHandle: address,
        consumerGeneration: workerMailbox.generation,
        consumerSource: activeDispatch ? 'dispatch' : 'attachment',
        wakeTypes,
        recordTaken: args.recordMutationReceipt
          ? (taken) => {
              recorded = result(taken)
              args.recordMutationReceipt?.(recorded)
            }
          : undefined
      })
    } catch (error) {
      throw asDispatchFence(error)
    }
  }
  if (params.all === true || (params.unread === false && params.peek !== true)) {
    return view(db.getAllMessagesForHandle(address, 100, typeFilter))
  }
  if (signal?.aborted) {
    return { ...result(undefined), cancelled: true, connectionLost: true }
  }
  if (params.peek) {
    const messages = readPeek()
    if (messages.length > 0 || !params.wait) {
      return view(messages)
    }
  } else {
    const batch = takeDelivery(params.wait ? typeFilter : args.wakeTypes)
    if (batch || !params.wait) {
      return recorded ?? result(batch)
    }
  }

  // Binding can happen during recovery, before run-create/run-use can cancel this wait.
  const waitResult =
    activeDispatch && currentDispatchAssigneeRun(runtime, db, activeDispatch)
      ? 'cancelled'
      : await runtime.waitForMessage(address, {
          typeFilter: typeFilter as string[] | undefined,
          timeoutMs: params.timeoutMs ?? undefined,
          signal
        })
  try {
    await revalidateWorkerMailbox()
    if (readCurrentGeneration() !== workerMailbox.generation) {
      throw dispatchFenced()
    }
    args.revalidateConsumer?.()
  } catch (error) {
    if (acknowledgedId && error instanceof OrchestrationError) {
      return {
        ...mailboxIdentity,
        ...interruptedAcknowledgedCheck(deliveryRunId, acknowledgedId, 'consumer_fenced'),
        acknowledged: acknowledgedId,
        count: 0
      }
    }
    throw error
  }
  if (waitResult === 'timed_out' || waitResult === 'cancelled' || signal?.aborted) {
    return {
      ...result(undefined),
      timedOut: waitResult === 'timed_out',
      cancelled: waitResult === 'cancelled' || signal?.aborted === true,
      connectionLost: signal?.aborted === true
    }
  }
  if (params.peek) {
    return view(readPeek())
  }
  const batch = waitResult.share(`${address}:${workerMailbox.generation}`, () =>
    takeDelivery(typeFilter)
  )
  const receipt = recorded ?? result(batch)
  if (batch && !recorded) {
    args.recordMutationReceipt?.(receipt)
  }
  return receipt
}
