import { defineMethod } from '../../../core'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { clampOrchestrationAskTimeoutMs } from '../../../../../../shared/orchestration-ask-timeout'
import { isGroupAddress } from '../../../../orchestration/groups'
import { normalizeAgentMentionHandle } from '../../../../../../shared/agent-mention-handle'
import { parseQuirkySessionAddress } from '../../../../../../shared/quirky-session-address'
import { resolveAgentMentionMailRecipient } from '../../../../agent-mentions/agent-mention-runtime'
import { dispatchReportMailbox } from '../../../../orchestration/dispatch-report-mailbox'
import { AskParams } from '../schemas'
import { assertFederatedRunTarget, assertLocalOrchestrationRun } from '../routing'
import { askRemoteRunHome } from './ask-remote'
import {
  mailboxAddressOf,
  runCoordinatorKey
} from '../../../../orchestration/orchestration-caller-identity'
import { resolveOrchestrationParty } from '../../../../orchestration/orchestration-party'
import { assertLifecycleCallerIsNotAnotherParty } from './lifecycle-caller-fence'
import { assertWorkerCanReport } from '../../../../orchestration/worker-report-admission'
import {
  askedQuestionReceipt,
  waitForQuestionAnswer
} from '../../../../orchestration/question-answer-delivery'

const MENTION_UNAVAILABLE = 'Ask handle does not name the current coordinator of your owning Run.'

export const ORCHESTRATION_ASK_METHODS = [
  defineMethod({
    name: 'orchestration.ask',
    permission: 'workspace',
    params: AskParams,
    handler: async (
      params,
      {
        runtime,
        signal,
        recordMutationReceipt,
        orchestrationCaller,
        orchestrationCompatibilityEvidence
      }
    ) => {
      const atAddress = params.to && isGroupAddress(params.to) ? params.to : undefined
      const mention = atAddress ? normalizeAgentMentionHandle(atAddress) : null
      // Why: group addresses have no unambiguous first-answer authority.
      if (atAddress && !mention) {
        throw new OrchestrationError(
          'invalid_argument',
          'ask does not support group addresses; ask your owning run:<id>, or use send for a non-blocking fan-out within your Run.'
        )
      }

      const db = runtime.getOrchestrationDb()
      const from = params.from ?? 'unknown'
      // Why: echoed on every return so a clamped caller reports the budget actually waited, not the one it asked for.
      const timeoutMs = clampOrchestrationAskTimeoutMs(params.timeoutMs)
      const paneKey = runtime.getTerminalPaneKey(from) ?? undefined
      if (!orchestrationCaller) {
        assertLifecycleCallerIsNotAnotherParty(runtime, {
          from,
          fromPaneKey: paneKey,
          evidence: orchestrationCompatibilityEvidence
        })
      }
      const remoteAttachment = paneKey ? db.findActiveRemoteAttachmentForPane(paneKey) : undefined
      if (mention && (params.resume || remoteAttachment)) {
        throw new OrchestrationError('invalid_argument', MENTION_UNAVAILABLE)
      }
      if (remoteAttachment && paneKey) {
        assertFederatedRunTarget(params, remoteAttachment.home_run_id)
        return askRemoteRunHome({
          params: { ...params, timeoutMs },
          runtime,
          signal,
          recordMutationReceipt,
          from,
          paneKey,
          dispatchId: remoteAttachment.dispatch_id,
          taskId: remoteAttachment.task_id,
          workerState: remoteAttachment.state
        })
      }
      const mentionOwner = mention
        ? parseQuirkySessionAddress(
            await resolveAgentMentionMailRecipient(params.to, runtime, db, 'exact-chat')
          )
        : null
      const activeDispatch = db.getActiveDispatchForIdentity(from, paneKey)
      if (!activeDispatch) {
        throw new OrchestrationError(
          'dispatch_inactive',
          'ask requires an active supervised Dispatch.'
        )
      }
      assertWorkerCanReport({
        dispatchId: activeDispatch.id,
        from,
        workerState: db.getWorkerDispatch(activeDispatch.id)?.state,
        processCurrent:
          !activeDispatch.process_incarnation ||
          db.isDispatchProcessCurrent({
            dispatchId: activeDispatch.id,
            paneKey: paneKey ?? null,
            processIncarnation: runtime.getTerminalProcessIncarnation(from)
          })
      })
      const options =
        params.options
          ?.split(',')
          .map((s) => s.trim())
          .filter(Boolean) ?? []
      let newQuestionTarget: string | undefined
      let question = params.resume ? db.getQuestion(params.resume) : undefined
      if (params.resume) {
        if (!question || question.dispatch_id !== activeDispatch.id) {
          throw new OrchestrationError(
            'question_not_found',
            `Question ${params.resume} does not belong to this active Dispatch.`
          )
        }
      } else {
        const run = db.getRun(activeDispatch.run_id)
        if (!run || run.legacy === 1) {
          throw new OrchestrationError(
            'run_not_found',
            `Run ${activeDispatch.run_id} was not found.`
          )
        }
        assertLocalOrchestrationRun(run)
        if (params.run && params.run !== run.id) {
          throw new OrchestrationError(
            'dispatch_run_mismatch',
            `Dispatch ${activeDispatch.id} belongs to Run ${run.id}, not ${params.run}.`
          )
        }
        const coordinator = runCoordinatorKey(run)
        const reportTo = dispatchReportMailbox(db, activeDispatch)
        if (mention) {
          if (!mentionOwner || mentionOwner !== coordinator.quirkySessionId) {
            throw new OrchestrationError('invalid_argument', MENTION_UNAVAILABLE)
          }
        } else if (
          params.to &&
          params.to !== `run:${run.id}` &&
          params.to !== reportTo &&
          resolveOrchestrationParty(params.to, db).address !== mailboxAddressOf(coordinator)
        ) {
          throw new OrchestrationError(
            'dispatch_run_mismatch',
            `ask from Dispatch ${activeDispatch.id} must target its owning Run ${run.id}.`
          )
        }
        // An explicit Run or coordinator target still reaches the Run; otherwise the asker's creator.
        const to = params.to && params.to !== reportTo ? `run:${run.id}` : reportTo
        const created = db.createQuestion({
          runId: run.id,
          dispatchId: activeDispatch.id,
          askerHandle: from,
          question: params.question as string,
          options,
          to
        })
        question = created.question
        newQuestionTarget = to
      }

      const questionId = question.message_id
      const result =
        !params.resume && params.wait === false
          ? askedQuestionReceipt(questionId, recordMutationReceipt)
          : waitForQuestionAnswer({
              runtime,
              questionId,
              readQuestion: () => db.getQuestion(questionId),
              closedMessage: `Question ${questionId} closed because its Dispatch is inactive.`,
              timeoutMs,
              signal,
              recordMutationReceipt
            })
      if (newQuestionTarget) {
        runtime.notifyMessageArrived(newQuestionTarget, 'question')
      }
      return result
    }
  })
]
