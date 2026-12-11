import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import {
  ApprovalAnswerParams,
  WorkerApprovalRespondParams
} from '../../../../../shared/rpc-contract/orchestration-approval-params'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../../../shared/structured-agent-session-mutation'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/structured-agent-session-registry'
import {
  coordinatorApprovalDispatch,
  currentWorkerApprovalSession,
  exactWorkerApprovalSession,
  readCoordinatorWorkerApproval,
  type RoutedWorkerApproval
} from './worker-approval-list'
import { activeCreatorDispatch } from '../../../orchestration/dispatch-report-mailbox'
import { replaceDispatchCapabilities } from '../../../orchestration/worker-terminal-redaction'
import { defineMethod, type RpcContext } from '../../core'
import { hasUserTransportProvenance } from '../../user-transport-provenance'
import { PublicRpcError } from '../../public-rpc-error'
import { isEquivalentPaneKey } from '../../../orchestration/db/pane-key-match'
import { CLAUDE_TERMINAL_APPROVAL_PREFIX } from '../../../orchestration/terminal-worker-approvals'
import { orchestrationCallerIdentity } from './runs/run-scope'

const DELIVERY_OUTCOME = 'delivered_not_confirmed_executed'

async function answerWorkerApproval(
  params: z.infer<typeof ApprovalAnswerParams>,
  context: RpcContext,
  scoped?: { coordinator: string; approval: RoutedWorkerApproval }
) {
  const { runtime, orchestrationCaller, caller, clientKind } = context
  const db = runtime.getOrchestrationDb()
  const dispatch = db.getDispatchContextById(params.dispatch)
  const handle = dispatch?.assignee_handle
  if (
    !dispatch ||
    dispatch.status !== 'dispatched' ||
    !handle ||
    (params.consumerGeneration !== undefined &&
      params.consumerGeneration !== dispatch.consumer_generation)
  ) {
    throw new PublicRpcError(
      'conflict',
      'dispatch_inactive',
      [],
      undefined,
      'This Dispatch has no active worker prompt.'
    )
  }
  const terminal = context.orchestrationCompatibilityCallerAuthority
  const actor =
    orchestrationCaller ??
    (terminal && (!params.from || params.from === terminal.terminalHandle)
      ? orchestrationCallerIdentity(runtime, {
          handle: terminal.terminalHandle,
          paneKey: terminal.paneKey,
          session: undefined
        })
      : undefined)
  const person = !actor && hasUserTransportProvenance(caller, clientKind)
  const permitted = (): boolean => {
    if (scoped) {
      const scope = coordinatorApprovalDispatch(scoped.coordinator, dispatch.id, context)
      if (
        !scope ||
        (scoped.approval.native &&
          exactWorkerApprovalSession(db, scope.dispatch) !== scoped.approval.native.sessionId)
      ) {
        return false
      }
    }
    const current = db.getDispatchContextById(dispatch.id)
    if (
      current?.status !== 'dispatched' ||
      current.assignee_handle !== handle ||
      current.consumer_generation !== dispatch.consumer_generation
    ) {
      return false
    }
    if (person) {
      return true
    }
    if (!actor || !runtime.coordinatorWorkerApprovalsEnabled() || !params.reason) {
      return false
    }
    if (!orchestrationCaller && terminal) {
      const live = runtime.getOrchestrationDispatchAuthority(terminal.terminalHandle)
      if (
        live?.processIncarnation !== terminal.processIncarnation ||
        live?.launchTokenHash !== terminal.launchTokenHash ||
        !live.paneKey ||
        !isEquivalentPaneKey(live.paneKey, terminal.paneKey)
      ) {
        return false
      }
    }
    const parent = activeCreatorDispatch(db, current)
    return parent
      ? (actor.quirkySessionId !== null &&
          parent.assignee_quirky_session_id === actor.quirkySessionId) ||
          Boolean(
            !orchestrationCaller &&
            terminal &&
            parent.assignee_pane_key &&
            isEquivalentPaneKey(terminal.paneKey, parent.assignee_pane_key) &&
            terminal.processIncarnation === parent.process_incarnation
          )
      : db.getCoordinatedRun(actor, current.run_id) !== undefined
  }
  if (!permitted()) {
    throw new PublicRpcError(
      'unauthorized',
      'worker_approval_requires_person',
      [],
      undefined,
      'A verified coordinator needs permission from the user and a reason to answer this prompt.'
    )
  }
  if (params.prompt.startsWith(CLAUDE_TERMINAL_APPROVAL_PREFIX)) {
    if (
      !(await runtime.terminalWorkerApprovals.answer({
        dispatchId: dispatch.id,
        approvalId: params.prompt,
        decision: params.decision,
        revalidate: permitted
      }))
    ) {
      throw new PublicRpcError(
        'conflict',
        'worker_approval_not_open',
        [],
        undefined,
        'The terminal worker no longer holds that approval.'
      )
    }
    return {
      dispatchId: dispatch.id,
      approvalId: params.prompt,
      decision: params.decision,
      outcome: DELIVERY_OUTCOME
    }
  }
  const native = scoped?.approval.native
  const sessionId = native?.sessionId ?? currentWorkerApprovalSession(db, handle)
  const host = getStructuredAgentSessionHost()
  const itemId = native?.itemId ?? params.prompt
  const prompt = native?.prompt ?? (sessionId && host?.readCurrentApproval(sessionId, itemId))
  if (
    !sessionId ||
    !host ||
    !prompt ||
    (params.revision !== undefined && params.revision !== prompt.revision)
  ) {
    throw new PublicRpcError(
      'conflict',
      'worker_approval_not_open',
      [],
      undefined,
      'No current chat approval matches this Dispatch and prompt.'
    )
  }
  const wanted = params.decision === 'allow' ? 'allow_once' : 'reject_once'
  const options = prompt.body.options.filter((option) => option.intent === wanted)
  const option = options.length === 1 && options[0]
  if (!option || (!person && params.decision === 'allow' && prompt.body.subject)) {
    throw new PublicRpcError(
      'conflict',
      'worker_approval_option_missing',
      [],
      undefined,
      'This prompt needs an answer in the worker’s own conversation.'
    )
  }
  const fields = {
    itemId,
    expectedRevision: prompt.revision,
    optionId: option.id
  }
  const callerKey = `orchestration-approval:${person ? 'person' : 'coordinator'}:${dispatch.id}`
  let providerAnswered = false
  const result = await host.respondToPrompt(
    { callerKey },
    {
      kind: 'approval',
      ...fields,
      canCommit: permitted,
      ...(native
        ? {
            expectedEpoch: prompt.epoch,
            singleUseApproval: true,
            onProviderAnswer: () => {
              providerAnswered = true
            }
          }
        : {}),
      envelope: {
        sessionId,
        clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
        expectedRuntimeFence: prompt.fence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.respondTo:approval',
          sessionId,
          fields
        })
      }
    }
  )
  if (
    !result.ok ||
    (native && !providerAnswered) ||
    result.value.resolution.resolvedBy !== callerKey
  ) {
    throw new PublicRpcError(
      'conflict',
      'worker_approval_not_open',
      [],
      undefined,
      'The worker did not take this answer. Check whether the prompt is still open.'
    )
  }
  if (params.reason && actor && db.getDispatchContextById(dispatch.id)?.status === 'dispatched') {
    const message = db.insertMessage({
      runId: dispatch.run_id,
      from: actor.address,
      to: `dispatch:${dispatch.id}`,
      subject: `Coordinator ${params.decision === 'allow' ? 'allowed' : 'denied'} a permission request`,
      body: replaceDispatchCapabilities(params.reason).value,
      type: 'status'
    })
    runtime.notifyMessageArrived(message.to_handle, message.type)
  }
  return {
    dispatchId: dispatch.id,
    approvalId: params.prompt,
    decision: params.decision,
    outcome: DELIVERY_OUTCOME,
    option: option.label
  }
}

export const ORCHESTRATION_WORKER_APPROVAL_METHODS = [
  defineMethod({
    name: 'orchestration.approvalAnswer',
    permission: 'workspace',
    params: ApprovalAnswerParams,
    handler: (params, context) => answerWorkerApproval(params, context)
  }),
  defineMethod({
    name: 'orchestration.approvalRespond',
    permission: 'workspace',
    params: WorkerApprovalRespondParams,
    handler: (params, context) => {
      const { sessionId, ...answer } = params
      const current = readCoordinatorWorkerApproval(sessionId, answer, context)
      if (
        !current ||
        !(answer.decision === 'allow' ? current.preview.canAllow : current.preview.canDeny)
      ) {
        throw new PublicRpcError(
          'conflict',
          'worker_approval_not_open',
          [],
          undefined,
          'The worker’s request changed or needs a response in its own conversation.'
        )
      }
      return answerWorkerApproval(answer, context, { coordinator: sessionId, approval: current })
    }
  })
]
