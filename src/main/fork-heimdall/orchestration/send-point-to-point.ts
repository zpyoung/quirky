// Forked from src/main/runtime/rpc/methods/orchestration/messaging/send-point-to-point.ts at 4bb6f2072b07c1f0664b809551f77754700570e4.
import type { MessageType, OrchestrationDb } from '../../runtime/orchestration/db'
import type { QuirkyRuntimeService } from '../../runtime/quirky-runtime'
import { reconcileLifecycleMessage } from '../../runtime/orchestration/lifecycle-reconciliation'
import { bindCoordinatorMutationPayload } from '../../runtime/orchestration/dispatch-message-binding'
import { copyHelperEscalationToRun } from '../../runtime/orchestration/dispatch-report-mailbox'
import {
  isDispatchMutationMessageType,
  parseMessageTaskId
} from '../../runtime/rpc/methods/orchestration/schemas'
import type { SendParams } from '../../runtime/rpc/methods/orchestration/schemas'
import { legacyWorkerDeliveryContract } from '../../runtime/rpc/methods/orchestration/routing'
import { exposeMessage } from '../../runtime/rpc/methods/orchestration/messaging/mailbox-message-receipt'
import { recordReceiptForPostCommitNudge } from '../../runtime/rpc/methods/orchestration/messaging/mutation-replay-nudge'
import type { SendRecipientWarning } from '../../runtime/rpc/methods/orchestration/messaging/recipient-routing'
import { interruptWorkerTurnAndNudge } from '../../runtime/rpc/methods/orchestration/worker/worker-turn-interrupt'
import { preflightPointToPointHeimdallSubmission } from './submission-preflight'
import {
  workerReportRefusal,
  type WorkerReportRefusal
} from '../../runtime/orchestration/worker-report-admission'
import type { z } from 'zod'

type SendParamsInput = z.infer<typeof SendParams>
type SendReceipt = <T extends object>(receipt: T) => T & { warnings?: SendRecipientWarning[] }

export async function sendPointToPointMessage(args: {
  params: SendParamsInput
  runtime: QuirkyRuntimeService
  db: OrchestrationDb
  from: string
  to: string
  dispatchId: string | undefined
  interruptDispatchId?: string
  passiveStatus?: boolean
  messageRunId: string | undefined
  senderPaneKey: string | undefined
  legacyCoordinatorRunId: string | undefined
  resolveProcessIncarnation: () => string | undefined
  revalidateLegacyCoordinator: (() => string) | undefined
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
  markWorkerDoneMutationEffectFree: (() => void) | undefined
  withSendWarnings: SendReceipt
}): Promise<unknown> {
  const {
    params,
    runtime,
    db,
    from,
    to,
    dispatchId,
    messageRunId,
    senderPaneKey,
    legacyCoordinatorRunId,
    resolveProcessIncarnation,
    revalidateLegacyCoordinator,
    recordMutationReceipt,
    markWorkerDoneMutationEffectFree,
    withSendWarnings
  } = args
  // Point-to-point — existing single-recipient behavior
  revalidateLegacyCoordinator?.()
  const messageType: MessageType = params.type ?? 'status'
  const processIncarnation = isDispatchMutationMessageType(messageType)
    ? resolveProcessIncarnation()
    : undefined
  if (messageType === 'worker_done') {
    markWorkerDoneMutationEffectFree?.()
  }
  const preflightDispatch = dispatchId ? db.getDispatchContextById(dispatchId) : undefined
  const preflightRejection = await preflightPointToPointHeimdallSubmission({
    runtime,
    runId: messageRunId,
    dispatchId,
    from,
    messageType,
    subject: params.subject,
    body: params.body,
    payload: params.payload,
    authorized:
      messageType !== 'worker_done' ||
      Boolean(
        preflightDispatch &&
        !lifecycleRefusal({
          db,
          dispatch: preflightDispatch,
          from,
          paneKey: senderPaneKey,
          processIncarnation,
          taskId: parseMessageTaskId(params.payload),
          coordinatorMutation: false
        }) &&
        db.isDispatchMessageSender({
          dispatchId: preflightDispatch.id,
          handle: from,
          paneKey: senderPaneKey
        })
      )
  })
  if (preflightRejection) {
    return withSendWarnings(preflightRejection)
  }
  const commitMessage = () => {
    const dispatch = dispatchId ? db.getDispatchContextById(dispatchId) : undefined
    const msg = db.insertMessage({
      from,
      to,
      subject: params.subject,
      body: params.body,
      type: messageType,
      priority: params.priority,
      threadId: params.threadId,
      payload: dispatch
        ? bindCoordinatorMutationPayload(messageType, params.payload, dispatch.id)
        : params.payload,
      senderPaneKey,
      runId: messageRunId,
      passive: args.passiveStatus,
      deliveryContract: legacyWorkerDeliveryContract(
        runtime,
        messageRunId ?? legacyCoordinatorRunId,
        to
      )
    })
    if (isDispatchMutationMessageType(msg.type)) {
      const taskId = parseMessageTaskId(params.payload)
      const coordinatorMutation = msg.type === 'escalation' || msg.type === 'decision_gate'
      const refusal = lifecycleRefusal({
        db,
        dispatch,
        from,
        paneKey: senderPaneKey,
        processIncarnation,
        taskId,
        coordinatorMutation
      })
      if (refusal) {
        const rejection =
          db.convertLifecycleMessageToRejection(msg.id, refusal.code, refusal.reason) ?? msg
        const receipt = withSendWarnings({
          message: exposeMessage(rejection),
          lifecycle: {
            action: 'rejected',
            code: refusal.code,
            reason: refusal.reason
          }
        })
        return recordReceiptForPostCommitNudge(recordMutationReceipt, receipt, () =>
          runtime.notifyMessageArrived(rejection.to_handle, rejection.type)
        )
      }
    }

    if (msg.type === 'worker_done' || msg.type === 'heartbeat') {
      const reconciled = reconcileLifecycleMessage(db, msg)
      // Why: a suppressed message is already read, so skip waking a check waiter to an empty result.
      if (reconciled.action === 'suppressed' || msg.type === 'heartbeat') {
        return recordReceiptForPostCommitNudge(
          recordMutationReceipt,
          withSendWarnings({ message: exposeMessage(msg) }),
          () => undefined,
          null
        )
      }
      if (reconciled.action === 'rejected') {
        const rejection = db.getMessageById(msg.id) ?? msg
        const receipt = withSendWarnings({
          message: exposeMessage(rejection),
          lifecycle: reconciled
        })
        return recordReceiptForPostCommitNudge(recordMutationReceipt, receipt, () =>
          runtime.notifyMessageArrived(rejection.to_handle, rejection.type)
        )
      }
      const receipt = withSendWarnings({
        message: exposeMessage(msg),
        lifecycle: reconciled,
        next: 'Recorded. End your turn.'
      })
      return recordReceiptForPostCommitNudge(recordMutationReceipt, receipt, () =>
        runtime.notifyMessageArrived(msg.to_handle, msg.type)
      )
    }
    const copy = copyHelperEscalationToRun(db, msg)
    if (copy) {
      db.markAsDelivered([copy.id], copy.to_handle)
    }
    const receipt = withSendWarnings({
      message: exposeMessage(msg),
      ...(args.passiveStatus
        ? { passive: true, next: 'Recorded without waking your coordinator.' }
        : {})
    })
    return args.passiveStatus
      ? recordReceiptForPostCommitNudge(recordMutationReceipt, receipt, () => undefined, null)
      : recordReceiptForPostCommitNudge(recordMutationReceipt, receipt, () =>
          runtime.notifyMessageArrived(msg.to_handle, msg.type)
        )
  }
  // Why: worker_done wakes the Run only after its mailbox row, settlement, and replay receipt commit together.
  const committed =
    messageType === 'worker_done'
      ? db.commitWorkerDoneMessageMutation(commitMessage)
      : commitMessage()
  if (args.interruptDispatchId) {
    const interrupt = interruptWorkerTurnAndNudge({
      runtime,
      dispatchId: args.interruptDispatchId,
      nudge: committed.nudge
    })
    return { ...committed.receipt, interrupt }
  }
  committed.nudge()
  return committed.receipt
}

type LifecycleRefusal = {
  code: 'sender_not_assignee' | 'task_dispatch_mismatch' | WorkerReportRefusal['code']
  reason: string
}

function lifecycleRefusal(args: {
  db: OrchestrationDb
  dispatch: ReturnType<OrchestrationDb['getDispatchContextById']>
  from: string
  paneKey: string | undefined
  processIncarnation: string | undefined
  taskId: string | undefined
  coordinatorMutation: boolean
}): LifecycleRefusal | null {
  const { db, dispatch, from, paneKey, processIncarnation, taskId, coordinatorMutation } = args
  if (!dispatch) {
    return coordinatorMutation
      ? {
          code: 'sender_not_assignee',
          reason: 'No active Dispatch belongs to this message sender.'
        }
      : null
  }
  if (coordinatorMutation && taskId && taskId !== dispatch.task_id) {
    return {
      code: 'task_dispatch_mismatch',
      reason: `Task ${taskId} does not belong to Dispatch ${dispatch.id}.`
    }
  }
  const refusal = workerReportRefusal({
    dispatchId: dispatch.id,
    from,
    workerState: db.getWorkerDispatch(dispatch.id)?.state,
    processCurrent:
      !dispatch.process_incarnation ||
      db.isDispatchProcessCurrent({
        dispatchId: dispatch.id,
        paneKey: paneKey ?? null,
        processIncarnation: processIncarnation ?? null
      })
  })
  if (refusal || dispatch.process_incarnation) {
    return refusal
  }
  return !coordinatorMutation ||
    db.isDispatchMessageSender({ dispatchId: dispatch.id, handle: from, paneKey })
    ? null
    : {
        code: 'sender_not_assignee',
        reason: `Terminal ${from} does not own Dispatch ${dispatch.id}.`
      }
}
