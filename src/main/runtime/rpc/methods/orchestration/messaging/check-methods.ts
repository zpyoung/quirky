import { defineMethod } from '../../../core'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { CheckParams } from '../schemas'
import { parseMessageTypes } from '../routing'
import { withRunCheckNext } from '../receipt-next'
import { checkRunMailbox } from './check-run'
import { checkWorkerMailbox } from './check-worker'
import { checkDirectMailbox } from './check-direct'
import { assertLifecycleCallerIsNotAnotherParty } from './lifecycle-caller-fence'
import { handsOverBatch } from './mailbox-message-receipt'
import { orchestrationSkillRecoveryData } from '../../../../../../shared/orchestration-rpc-contract'
import { hasRunBindingKey } from '../../../../orchestration/orchestration-caller-identity'
import { orchestrationCallerIdentity } from '../runs/run-scope'
import {
  callerHoldsDispatchPane,
  dispatchFenced,
  isSupersededDispatch
} from './dispatch-mailbox-fence'
import {
  assertStructuredTurnMailAudience,
  readStructuredTurnMailAudience
} from './structured-turn-mail-audience'

export const ORCHESTRATION_CHECK_METHODS = [
  defineMethod({
    name: 'orchestration.check',
    permission: 'workspace',
    params: CheckParams,
    handler: async (
      params,
      {
        orchestrationCompatibilityEvidence,
        orchestrationCaller,
        runtime,
        signal,
        legacyCoordinatorRunId,
        revalidateLegacyCoordinator,
        recordMutationReceipt
      }
    ) => {
      const db = runtime.getOrchestrationDb()
      const handle = params.terminal ?? 'unknown'
      const typeFilter = parseMessageTypes(params.types)

      const caller = orchestrationCallerIdentity(runtime, {
        handle,
        session: orchestrationCaller,
        // Why: a live runtime handle is authoritative; pane metadata is only the restart fallback.
        paneKey: runtime.getTerminalPaneKey(handle) ?? params.terminalPaneKey
      })
      const paneKey = caller.paneKey ?? undefined
      const audience = readStructuredTurnMailAudience(orchestrationCaller)
      const audienceRun = audience?.notice.mailbox.startsWith('run:')
        ? audience.notice.mailbox.slice(4)
        : undefined
      const runId = params.run ?? audienceRun
      const boundRun = hasRunBindingKey(caller) ? db.getCurrentRunForCoordinator(caller) : undefined
      const acknowledgeOnly =
        !!params.ack &&
        (params.ackOnly ??
          // Older CLIs expect a bare ack to perform another read.
          (!params.compatibilityCliCommand &&
            params.unread === undefined &&
            !params.peek &&
            !params.all &&
            !params.wait))
      const consumingCheck = params.peek !== true && params.all !== true && params.unread !== false
      if (!orchestrationCaller && (consumingCheck || params.ack)) {
        assertLifecycleCallerIsNotAnotherParty(runtime, {
          from: handle,
          fromPaneKey: paneKey,
          evidence: orchestrationCompatibilityEvidence,
          checkingMail: true
        })
      }
      if (runId || (boundRun && !audience?.notice.mailbox.startsWith('dispatch:'))) {
        if (audience) {
          const selectedRun = runId ? db.getRun(runId) : boundRun
          assertStructuredTurnMailAudience(
            audience,
            `run:${runId ?? boundRun?.id}`,
            selectedRun?.consumer_generation
          )
        }
        const result = await checkRunMailbox({
          params: runId === params.run ? params : { ...params, run: runId },
          runtime,
          db,
          handle,
          paneKey,
          callerSession: orchestrationCaller,
          typeFilter,
          signal,
          legacyCoordinatorRunId,
          revalidateLegacyCoordinator,
          revalidateTurn: audience?.revalidate,
          orchestrationCompatibilityEvidence,
          recordMutationReceipt,
          acknowledgeOnly
        })
        return consumingCheck &&
          !acknowledgeOnly &&
          (!typeFilter || handsOverBatch(result)) &&
          !(result && typeof result === 'object' && 'dispatchId' in result)
          ? withRunCheckNext(runtime, result)
          : result
      }

      const activeDispatch = db.getActiveDispatchForIdentity(handle, paneKey)
      // Why: reading another pane's Dispatch mail is wrong in every mode, so peek is fenced too.
      if (activeDispatch && !callerHoldsDispatchPane(activeDispatch, paneKey)) {
        throw dispatchFenced()
      }
      const remoteAttachment =
        !activeDispatch && paneKey ? db.findActiveRemoteAttachmentForPane(paneKey) : undefined
      if (
        remoteAttachment &&
        !db.isRemoteAttachmentProcessCurrent({
          dispatchId: remoteAttachment.dispatch_id,
          paneKey: paneKey ?? null,
          processIncarnation: runtime.getTerminalProcessIncarnation(handle)
        })
      ) {
        throw new OrchestrationError(
          'dispatch_inactive',
          `Dispatch ${remoteAttachment.dispatch_id} is no longer attached to this worker process.`
        )
      }
      if (activeDispatch || remoteAttachment) {
        assertStructuredTurnMailAudience(
          audience,
          `dispatch:${activeDispatch?.id ?? remoteAttachment?.dispatch_id}`,
          activeDispatch?.consumer_generation ?? remoteAttachment?.consumer_generation
        )
        return checkWorkerMailbox({
          params,
          runtime,
          db,
          handle,
          paneKey,
          typeFilter,
          signal,
          activeDispatch,
          remoteAttachment,
          revalidateConsumer: audience?.revalidate,
          recordMutationReceipt,
          acknowledgeOnly
        })
      }
      assertStructuredTurnMailAudience(audience, handle)
      // Why: an empty consuming check is the worker contract's "checkpoint, not a failure", so a
      // caller whose Attempt moved on has to be told rather than handed an empty direct mailbox.
      // This outranks the pane guard: a paneless loser cannot run-use anyway, it has to stop.
      const settledDispatch = consumingCheck ? db.getLatestDispatchForTerminal(handle) : undefined
      if (settledDispatch && isSupersededDispatch(settledDispatch)) {
        throw dispatchFenced()
      }
      // Why: a consuming check on a handle with no live pane and no Dispatch can never see
      // Run mail, so an empty inbox would read as "nothing yet" instead of a stale caller.
      if (!hasRunBindingKey(caller) && consumingCheck) {
        throw new OrchestrationError(
          'stable_pane_required',
          `Terminal ${handle} has no live pane and no active Dispatch, so a consuming check here can never receive mail. Run check from the agent's own live terminal.`,
          orchestrationSkillRecoveryData()
        )
      }
      return checkDirectMailbox({ params, runtime, db, handle, typeFilter, signal })
    }
  })
]
