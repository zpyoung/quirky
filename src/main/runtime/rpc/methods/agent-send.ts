import type { z } from 'zod'
import {
  AgentChatSendCheckpointSchema,
  type AgentSendResult
} from '../../../../shared/agent-send-wait-contract'
import { formatQuirkySessionAddress } from '../../../../shared/quirky-session-address'
import { isOrchestrationRetryRequestId } from '../../../../shared/orchestration-retry-request-id'
import type { AgentSendParams } from '../../../../shared/rpc-contract/agent-send-wait-params'
import { SendBody } from '../../../../shared/rpc-contract/structured-agent-session-message-params'
import { agentSessionSendBodyFingerprint } from '../../../../shared/structured-agent-session-send-mutation'
import type { RuntimeTerminalSend } from '../../../../shared/runtime-terminal-send-contract'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import { STRUCTURED_AGENT_SESSION_SUBMISSION_MISSING } from '../../../../shared/structured-agent-session-send-evidence'
import { sendAgentTurn } from '../../orchestration/send-agent-turn'
import { mintAgentSessionOperationId } from '../../orchestration/structured-pointer-operation-id'
import { clearedInto } from '../../orchestration/structured-session-lineage'
import type { RpcContext } from '../core'
import { InvalidArgumentError } from '../core'
import { resolveAgentSendTarget } from './agent-send-target'
import { hashCanonical } from '../orchestration-mutation-receipt'
import { requireInstalledStructuredHost } from './structured-agent-session-gate'
import { sendTerminalInput } from './terminal/terminal-send-method'

const UNKNOWN_CHAT_REFUSALS: Readonly<Record<string, true>> = {
  agent_session_operation_unknown: true,
  agent_session_ownership_unknown: true,
  agent_session_journal_unreadable: true,
  agent_session_owner_restart_failed: true
}

export async function sendToAgent(
  params: z.infer<typeof AgentSendParams>,
  ctx: RpcContext
): Promise<AgentSendResult> {
  const {
    runtime,
    orchestrationMutation,
    recordMutationReceipt,
    pendingAgentSend,
    checkpointAgentSend
  } = ctx
  if (
    !orchestrationMutation ||
    !isOrchestrationRetryRequestId(orchestrationMutation.requestId) ||
    !recordMutationReceipt ||
    !checkpointAgentSend ||
    (params.replayOnly && pendingAgentSend === undefined)
  ) {
    throw new OrchestrationError(
      'agent_send_unkeyed',
      'No send was attempted. Use quirky agent send to get a request ID.'
    )
  }
  const requestId = orchestrationMutation.requestId
  const unknownOutcome = () =>
    new OrchestrationError(
      'operation_unknown',
      `Agent send ${requestId} may have landed. It was not sent again.`,
      { requestId }
    )
  let saved: z.infer<typeof AgentChatSendCheckpointSchema> | undefined
  if (pendingAgentSend !== undefined) {
    try {
      saved = AgentChatSendCheckpointSchema.parse(JSON.parse(pendingAgentSend))
    } catch {
      throw unknownOutcome()
    }
    if (saved.requestId !== requestId) {
      throw unknownOutcome()
    }
  }
  const target = saved
    ? {
        kind: 'chat' as const,
        sessionId: saved.chat.sessionId,
        worktreeId: saved.worktreeId,
        quirkySessionId: saved.quirkySessionId
      }
    : await resolveAgentSendTarget(runtime, params.id)
  if (
    ctx.approvedAgentSendWorktree !== undefined &&
    target.worktreeId !== ctx.approvedAgentSendWorktree
  ) {
    throw new OrchestrationError(
      'agent_unavailable',
      'The agent moved to a different workspace. No message was sent.'
    )
  }
  const caller = ctx.orchestrationCaller
  const terminalEvidence = ctx.orchestrationCompatibilityEvidence
  if (
    target.quirkySessionId === caller?.quirkySessionId ||
    (target.kind === 'chat' && target.sessionId === caller?.sessionId) ||
    (target.kind === 'terminal' &&
      (target.handle === caller?.terminalHandle ||
        (!ctx.pairedDeviceId &&
          terminalEvidence?.terminalHandle === target.handle &&
          runtime.verifyOrchestrationCompatibilityCaller(terminalEvidence, {
            currentRuntimeLaunchSufficient: true
          }) !== null)))
  ) {
    throw new InvalidArgumentError('An agent cannot send to its own session. Nothing was sent.')
  }
  const text = caller
    ? `Message from Quirky agent ${formatQuirkySessionAddress(caller.quirkySessionId)}:\n\n${params.text}`
    : params.text
  const identity = { v: 1, quirkySessionId: target.quirkySessionId, requestId } as const
  let effectPossible = saved !== undefined
  const markEffectPossible = () => {
    ctx.markMutationEffectPossible?.()
    effectPossible = true
  }
  if (target.kind === 'terminal') {
    if (params.now) {
      throw new InvalidArgumentError('--now is only for chat agents. No terminal input was sent.')
    }
    const resultOf = (send: RuntimeTerminalSend): AgentSendResult => {
      if (send.accepted && send.prompt) {
        return {
          status: 'accepted',
          receipt: {
            ...identity,
            kind: 'terminal',
            delivery: 'admitted_submitted',
            terminal: { handle: target.handle, prompt: send.prompt }
          }
        }
      }
      if (effectPossible) {
        throw unknownOutcome()
      }
      return {
        status: 'refused',
        code: 'agent_unavailable',
        message:
          send.refusedReason === 'permission'
            ? 'The terminal agent is waiting for permission.'
            : 'The terminal agent is no longer writable or its input is locked.'
      }
    }
    try {
      const { send } = await sendTerminalInput(
        {
          terminal: target.handle,
          text,
          enter: true,
          agentPrompt: true,
          client: { id: 'quirky-cli', type: 'desktop' }
        },
        {
          ...ctx,
          markMutationEffectPossible: markEffectPossible,
          orchestrationMutation: {
            ...orchestrationMutation,
            requestId: hashCanonical([orchestrationMutation.callerFingerprint, requestId])
          }
        },
        {
          id: target.quirkySessionId,
          recordPrompt: (send) => recordMutationReceipt(resultOf(send))
        }
      )
      return resultOf(send)
    } catch (error) {
      throw effectPossible ? unknownOutcome() : error
    }
  }

  const body = SendBody.safeParse({
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }]
  })
  if (!body.success) {
    throw new InvalidArgumentError('Message is too large. Nothing was sent.')
  }
  const host = await requireInstalledStructuredHost(ctx, target.sessionId)
  const journal = await host.conversationJournal(target.sessionId)
  const chat = saved?.chat ?? {
    sessionId: target.sessionId,
    epoch: journal.cursor().epoch,
    operationId: mintAgentSessionOperationId(Date.now()),
    fingerprint: agentSessionSendBodyFingerprint(target.sessionId, body.data)
  }
  if (saved && agentSessionSendBodyFingerprint(target.sessionId, body.data) !== chat.fingerprint) {
    throw unknownOutcome()
  }
  const fence = saved?.fence ?? host.deps.store.getRecord(target.sessionId)?.lease.runtimeFence
  if (fence === undefined) {
    throw new OrchestrationError(
      'agent_unavailable',
      'The chat has no current session record. Nothing was sent.'
    )
  }
  if (!saved) {
    checkpointAgentSend({ ...identity, kind: 'chat', chat, fence, worktreeId: target.worktreeId })
  }
  const beforeRun = () => {
    const current = host.deps.store.getRecord(target.sessionId)
    if (
      !current ||
      current.location.workspaceId !== target.worktreeId ||
      clearedInto(current) ||
      journal.cursor().epoch !== chat.epoch
    ) {
      throw new OrchestrationError(
        'agent_unavailable',
        'The chat changed before the send. Nothing was sent.'
      )
    }
    if (ctx.signal?.aborted) {
      throw new Error('request_aborted')
    }
    markEffectPossible()
  }
  let result
  try {
    result = await sendAgentTurn({
      kind: 'structured-session',
      host,
      sessionId: target.sessionId,
      callerKey: `agent-send:${orchestrationMutation.callerFingerprint}`,
      admissionOnly: true,
      turn: {
        body: caller
          ? {
              ...body.data,
              from: {
                kind: 'agent',
                senders: [runtime.orchestrationSenderNames.sender(caller.address)],
                orchestration: null
              }
            }
          : body.data,
        operationId: chat.operationId,
        expectedRuntimeFence: fence,
        delivery: params.now ? 'now' : 'queue',
        ...(!caller ? { personsMessage: true as const } : {}),
        beforeRun
      }
    })
  } catch (error) {
    throw effectPossible ? unknownOutcome() : error
  }
  if (result.kind === 'refused') {
    if (Object.hasOwn(UNKNOWN_CHAT_REFUSALS, result.refusal.code)) {
      throw unknownOutcome()
    }
    return { status: 'refused', code: result.refusal.code, message: result.refusal.message }
  }
  if (
    result.kind === 'sent' &&
    result.submission?.reason === STRUCTURED_AGENT_SESSION_SUBMISSION_MISSING
  ) {
    throw unknownOutcome()
  }
  const accepted: AgentSendResult = {
    status: 'accepted',
    receipt: {
      ...identity,
      kind: 'chat',
      delivery: result.kind === 'queued' ? 'admitted_queued' : 'admitted_submitted',
      chat
    }
  }
  recordMutationReceipt(accepted)
  return accepted
}
