import { defineMethod } from '../../../core'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { isGroupAddress } from '../../../../orchestration/groups'
import {
  dispatchReportMailbox,
  isDispatchReportType
} from '../../../../orchestration/dispatch-report-mailbox'
import { orchestrationSkillRecoveryData } from '../../../../../../shared/orchestration-rpc-contract'
import {
  SendParams,
  isDispatchMutationMessageType,
  isWorkerReportOutcome,
  parseRemoteWorkerPayload
} from '../schemas'
import { resolveMessageRun } from '../routing'
import {
  assertDispatchMailboxDeliverable,
  resolveBareOrchestrationRecipient,
  resolveRunBoundDispatchRecipient,
  type SendRecipientWarning
} from './recipient-routing'
import {
  readMutationReplayNudge,
  readWorkerDoneReplayNudge,
  stripMutationReplayNudge
} from '../../../orchestration-mutation-receipt'
import { replayMutationNudge } from './mutation-replay-nudge'
import { handBackReplayTargets } from '../../../../orchestration/db/messages/helper-mailbox-hand-back'
import { sendRemoteMessage } from './send-remote'
import { mayNameSession } from './session-recipient'
import { sendPointToPointMessage } from '../../../../../fork-heimdall/orchestration/send-point-to-point'
import { sendGroupMessage } from './send-group'
import { sendFederatedControlMail } from './send-control-mail'
import { orchestrationCallerIdentity } from '../runs/run-scope'
import { assertLifecycleCallerIsNotAnotherParty } from './lifecycle-caller-fence'
import { rewriteAgentMentionRecipient } from '../../../../agent-mentions/agent-mention-recipient'
import { agentMentionService } from '../../../../agent-mentions/agent-mention-runtime'
import { reopenSettledWorker } from '../worker/worker-follow-up'
import { resolveDispatchCreator } from '../runs/dispatch-creator'

export const ORCHESTRATION_SEND_METHODS = [
  defineMethod({
    name: 'orchestration.send',
    permission: 'workspace',
    params: SendParams,
    handler: async (
      sentParams,
      {
        runtime,
        legacyCoordinatorRunId,
        revalidateLegacyCoordinator,
        orchestrationCompatibilityCallerAuthority,
        recordMutationReceipt,
        markWorkerDoneMutationEffectFree,
        replayedMutationReceipt,
        orchestrationCaller,
        orchestrationCompatibilityEvidence,
        signal
      }
    ) => {
      const db = runtime.getOrchestrationDb()
      const params = {
        ...sentParams,
        to: await rewriteAgentMentionRecipient(sentParams.to, async () => {
          // handles live on session records, which the host opens lazily
          await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
          return agentMentionService(() => db).directory
        })
      }
      const legacyReplayNudge = readWorkerDoneReplayNudge(
        'orchestration.send',
        params,
        replayedMutationReceipt
      )
      const replayNudge =
        readMutationReplayNudge(replayedMutationReceipt) ??
        (legacyReplayNudge
          ? { kind: 'messages' as const, targets: [legacyReplayNudge] }
          : undefined)
      if (replayNudge) {
        replayMutationNudge(runtime, replayNudge)
        const settled =
          params.type === 'worker_done' ? settledDispatchId(replayedMutationReceipt) : undefined
        // Why: derived, since the executor's receipt rewrites drop stored hand-back targets.
        for (const target of settled ? handBackReplayTargets(db, settled) : []) {
          runtime.notifyMessageArrived(target.to, target.type)
        }
        return stripMutationReplayNudge(replayedMutationReceipt)
      }
      const from = params.from ?? 'unknown'
      const attestedCaller =
        orchestrationCompatibilityCallerAuthority?.terminalHandle === from
          ? orchestrationCompatibilityCallerAuthority
          : undefined
      // Why: attested hook identity survives graph remount; caller params never supply lifecycle authority.
      const sender = orchestrationCallerIdentity(runtime, {
        handle: from,
        session: orchestrationCaller,
        paneKey: attestedCaller?.paneKey ?? runtime.getTerminalPaneKey(from)
      })
      const senderPaneKey = sender.paneKey ?? undefined
      // Why: a session caller was already bound to its own identity at the dispatch entry.
      if (
        (isDispatchMutationMessageType(params.type) || params.interrupt) &&
        !orchestrationCaller
      ) {
        assertLifecycleCallerIsNotAnotherParty(runtime, {
          from,
          fromPaneKey: senderPaneKey,
          evidence: orchestrationCompatibilityEvidence
        })
      }
      const remoteAttachment = senderPaneKey
        ? db.findActiveRemoteAttachmentForPane(senderPaneKey)
        : undefined
      if (remoteAttachment && senderPaneKey) {
        return sendRemoteMessage({
          params,
          runtime,
          db,
          from,
          senderPaneKey,
          remoteAttachment,
          processIncarnation:
            attestedCaller?.processIncarnation ??
            runtime.getTerminalProcessIncarnation(from) ??
            undefined,
          signal
        })
      }

      const runGroup =
        params.to && isGroupAddress(params.to) && !params.to.toLowerCase().startsWith('@worktree:')
      // Run groups validate their own audience; message scope cannot select a parent Dispatch.
      const routing = resolveMessageRun(runtime, {
        sender,
        to: params.to,
        runId: runGroup ? undefined : params.run,
        payload: runGroup ? undefined : params.payload,
        type: params.type
      })
      if (
        params.type === 'worker_done' &&
        !isWorkerReportOutcome(parseRemoteWorkerPayload(params.payload).outcome)
      ) {
        throw new OrchestrationError(
          'invalid_argument',
          'worker_done requires outcome=succeeded|failed for a current Dispatch.'
        )
      }
      if (params.to?.startsWith('task:')) {
        throw new OrchestrationError(
          'invalid_argument',
          'Task recipients are intentionally unsupported; use run:<id> or dispatch:<id>.'
        )
      }

      let to = params.to
      if (
        routing.run &&
        (!to ||
          ((params.type === 'worker_done' || params.type === 'heartbeat') && routing.dispatchId))
      ) {
        const reporting =
          routing.dispatchId && isDispatchReportType(params.type)
            ? db.getDispatchContextById(routing.dispatchId)
            : undefined
        to = reporting ? dispatchReportMailbox(db, reporting) : `run:${routing.run.id}`
      }
      if (!to) {
        throw new OrchestrationError(
          'run_required',
          'No recipient or active Dispatch Run could be resolved. No effects were applied.',
          orchestrationSkillRecoveryData()
        )
      }

      const sendWarnings: SendRecipientWarning[] = []
      let messageRunId = routing.run?.id
      if (!isGroupAddress(to) && !to.startsWith('run:') && !to.startsWith('dispatch:')) {
        if (mayNameSession(to)) {
          // Recipient routing reads the session record store, which the host opens lazily.
          await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
        }
        const recipient = resolveBareOrchestrationRecipient({
          runtime,
          db,
          handle: to,
          senderRunId: routing.run?.id,
          explicitRunId: params.run
        })
        if (!recipient.ok) {
          throw new OrchestrationError(recipient.code, recipient.message)
        }
        to = recipient.to
        messageRunId = recipient.runId
        if (recipient.warning) {
          sendWarnings.push(recipient.warning)
        }
      }
      let followUpDispatchId: string | undefined
      const withSendWarnings = <T extends object>(
        receipt: T
      ): T & { warnings?: SendRecipientWarning[]; followUpDispatchId?: string } =>
        sendWarnings.length || followUpDispatchId
          ? {
              ...receipt,
              ...(sendWarnings.length ? { warnings: sendWarnings } : {}),
              ...(followUpDispatchId
                ? {
                    followUpDispatchId,
                    ...(params.interrupt ? { interrupt: 'stop unavailable' } : {})
                  }
                : {})
            }
          : receipt

      if (!isGroupAddress(to)) {
        let addressedDispatchId = to.startsWith('dispatch:')
          ? to.slice('dispatch:'.length)
          : undefined
        const federatedTarget =
          addressedDispatchId && to === `dispatch:${addressedDispatchId}`
            ? db.getFederatedDispatch(addressedDispatchId)
            : undefined
        if (params.interrupt && federatedTarget) {
          throw new OrchestrationError(
            'capability_unsupported',
            '--interrupt is supported only for workers on this Run home. No message was sent.'
          )
        }
        // Federated targets perform their own liveness check before relaying.
        if (addressedDispatchId && !federatedTarget) {
          const addressed = db.getDispatchContextById(addressedDispatchId)
          if (params.interrupt && addressed) {
            const creatorId = db.resolveCreatorDispatchId(
              resolveDispatchCreator(runtime, from, orchestrationCaller)
            )
            const coordinator = db.getCurrentRunForCoordinator(sender)
            if (
              coordinator?.id !== addressed.run_id &&
              !(creatorId && creatorId === addressed.creator_dispatch_id)
            ) {
              throw new OrchestrationError(
                'consumer_fenced',
                'Only this worker’s coordinator or creating worker can interrupt it.'
              )
            }
          }
          if (
            addressed &&
            addressed.status !== 'pending' &&
            addressed.status !== 'dispatched' &&
            params.type !== 'status' &&
            !isDispatchMutationMessageType(params.type)
          ) {
            revalidateLegacyCoordinator?.()
            const reopened = await reopenSettledWorker({
              runtime,
              dispatchId: addressedDispatchId,
              from,
              callerSession: orchestrationCaller,
              devMode: params.devMode
            })
            if (reopened) {
              followUpDispatchId = reopened.dispatchId
              addressedDispatchId = reopened.dispatchId
              to = `dispatch:${addressedDispatchId}`
            }
          }
          assertDispatchMailboxDeliverable(runtime, db, addressedDispatchId)
          const runBound = resolveRunBoundDispatchRecipient(
            runtime,
            db,
            addressedDispatchId,
            params.run
          )
          if (runBound) {
            to = runBound.to
            messageRunId = runBound.runId
            sendWarnings.push(runBound.warning)
          }
        }
        const federatedControl = sendFederatedControlMail({
          params,
          runtime,
          db,
          from,
          to,
          messageRunId,
          revalidateLegacyCoordinator,
          recordMutationReceipt,
          withSendWarnings
        })
        if (federatedControl !== undefined) {
          return federatedControl
        }
        // Explicit, unthreaded status from a worker to its supervisor is informational.
        const statusDispatch =
          params.type === 'status' && !params.threadId && !params.interrupt
            ? db.getActiveDispatchForIdentity(sender.address, senderPaneKey)
            : undefined
        return sendPointToPointMessage({
          params,
          runtime,
          db,
          from,
          to,
          dispatchId: routing.dispatchId,
          interruptDispatchId:
            params.interrupt && !followUpDispatchId ? addressedDispatchId : undefined,
          passiveStatus: !!statusDispatch && dispatchReportMailbox(db, statusDispatch) === to,
          messageRunId,
          senderPaneKey,
          legacyCoordinatorRunId,
          resolveProcessIncarnation: () =>
            attestedCaller?.processIncarnation ??
            runtime.getTerminalProcessIncarnation(from) ??
            undefined,
          revalidateLegacyCoordinator,
          recordMutationReceipt,
          markWorkerDoneMutationEffectFree,
          withSendWarnings
        })
      }
      return sendGroupMessage({
        params,
        runtime,
        db,
        from,
        groupAddress: to,
        sender,
        senderPaneKey,
        senderRunId: routing.run?.id,
        explicitRunId: params.run,
        legacyCoordinatorRunId,
        revalidateLegacyCoordinator,
        recordMutationReceipt,
        withSendWarnings
      })
    }
  })
]

function settledDispatchId(receipt: unknown): string | undefined {
  if (!receipt || typeof receipt !== 'object' || !('lifecycle' in receipt)) {
    return undefined
  }
  const { lifecycle } = receipt
  return lifecycle &&
    typeof lifecycle === 'object' &&
    'dispatchId' in lifecycle &&
    typeof lifecycle.dispatchId === 'string'
    ? lifecycle.dispatchId
    : undefined
}
