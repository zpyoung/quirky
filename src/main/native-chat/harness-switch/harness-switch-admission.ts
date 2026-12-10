// Admission for `agentSession.switchHarness`, the same three checks every other mutation takes: the
// fingerprint the client declared, the operation-id ledger (an identical retry gets the original
// answer), and the runtime fence the client saw. It lives apart from the shared admission route
// because a switch answers with its own result type and runs its own steps inside the lane.

import {
  agentSessionFingerprintConflict,
  computeAgentSessionPayloadFingerprint
} from '../../../shared/agent-session-mutation-envelope'
import type { AgentSessionOperationRow } from '../../../shared/agent-session-operation-ledger'
import { refuse, type AgentSessionWireRefusal } from '../../../shared/agent-session-wire'
import { isAgentSessionRefusalError } from '../../../shared/agent-session-wire-refusals'
import {
  AGENT_SESSION_SWITCH_HARNESS_METHOD,
  type AgentSessionSwitchHarnessParams,
  type AgentSessionSwitchHarnessResult
} from '../../../shared/rpc-contract/structured-agent-session-switch-params'
import {
  agentSessionOperationOutcomeUnknown,
  resolveAgentSessionReplayOutcome
} from '../agent-session-wire/structured-agent-session-replay-outcome'
import type { HarnessSwitchHost } from './harness-switch-operation'
import type { StructuredAgentSessionCaller } from '../agent-session-wire/structured-agent-session-host-types'

/** What a switch answers: its result, or the refusal a mutation answers with when it was never run. */
export type HarnessSwitchAnswer =
  | AgentSessionSwitchHarnessResult
  | { ok: false; refusal: AgentSessionWireRefusal }

export type HarnessSwitchCaller = StructuredAgentSessionCaller

type Admission = { kind: 'admitted' } | { kind: 'answered'; answer: HarnessSwitchAnswer }

const MAX_REMEMBERED_ANSWERS = 128

const answered = (answer: HarnessSwitchAnswer): Admission => ({ kind: 'answered', answer })

const refusalAnswer = (refusal: AgentSessionWireRefusal): HarnessSwitchAnswer => ({
  ok: false,
  refusal
})

/** The digest clients derive over the same fields, with an absent `options` left out. */
export function harnessSwitchFingerprint(params: AgentSessionSwitchHarnessParams): string {
  return computeAgentSessionPayloadFingerprint({
    method: AGENT_SESSION_SWITCH_HARNESS_METHOD,
    sessionId: params.envelope.sessionId,
    fields: {
      agent: params.agent,
      ...(params.options ? { options: params.options } : {}),
      interrupt: params.interrupt,
      carryPrompts: params.carryPrompts
    }
  })
}

function answerKey(caller: HarnessSwitchCaller, params: AgentSessionSwitchHarnessParams): string {
  return `${caller.callerKey}\u0000${params.envelope.clientOperationId}`
}

/** Runs inside the session's serialize, before anything else a switch does. */
export async function admitHarnessSwitch(
  host: HarnessSwitchHost,
  caller: HarnessSwitchCaller,
  params: AgentSessionSwitchHarnessParams
): Promise<Admission> {
  const { envelope } = params
  const { store } = host.deps
  if (!store.getRecord(envelope.sessionId)) {
    return answered({ status: 'refused', reason: 'session-not-found' })
  }
  const hostFingerprint = harnessSwitchFingerprint(params)
  const conflict = agentSessionFingerprintConflict(envelope, hostFingerprint)
  if (conflict) {
    return answered(refusalAnswer(conflict))
  }
  let decision
  try {
    // The switch rests the chat itself, so the writer lease does not admit it.
    decision = await store.admitMutationOperation({
      callerKey: caller.callerKey,
      envelope,
      hostFingerprint,
      now: host.now(),
      conversationWrite: true
    })
  } catch (error) {
    if (isAgentSessionRefusalError(error)) {
      return answered(refusalAnswer(error.refusal))
    }
    throw error
  }
  if (!decision) {
    return answered({ status: 'refused', reason: 'session-not-found' })
  }
  const { admission, record } = decision
  if (admission.decision === 'refused') {
    return answered(refusalAnswer(admission.refusal))
  }
  if (admission.decision === 'replay') {
    return answered(replayedAnswer(host, caller, params, admission.row))
  }
  const currentFence = record.lease.runtimeFence
  if (envelope.expectedRuntimeFence !== currentFence) {
    const refusal = refuse(
      'agent_session_checkpoint_stale',
      { reason: 'fenceStale', currentFence },
      'The chat moved on since this switch was asked for.'
    )
    await recordHarnessSwitchRefusal(host, caller, params, refusal)
    return answered(refusalAnswer(refusal))
  }
  return { kind: 'admitted' }
}

function replayedAnswer(
  host: HarnessSwitchHost,
  caller: HarnessSwitchCaller,
  params: AgentSessionSwitchHarnessParams,
  row: AgentSessionOperationRow
): HarnessSwitchAnswer {
  const remembered = host.answers.get(answerKey(caller, params))
  if (remembered) {
    return remembered
  }
  const replay = resolveAgentSessionReplayOutcome({
    operationId: params.envelope.clientOperationId,
    outcome: row.outcome,
    reconstruct: () => null
  })
  return replay.decision === 'refuse'
    ? refusalAnswer(replay.refusal)
    : refusalAnswer(agentSessionOperationOutcomeUnknown(params.envelope.clientOperationId))
}

/** Settles the admitted operation with what the call answered, so a retry replays it. */
export async function recordHarnessSwitchResult(
  host: HarnessSwitchHost,
  caller: HarnessSwitchCaller,
  params: AgentSessionSwitchHarnessParams,
  result: AgentSessionSwitchHarnessResult
): Promise<void> {
  const key = answerKey(caller, params)
  host.answers.delete(key)
  host.answers.set(key, result)
  while (host.answers.size > MAX_REMEMBERED_ANSWERS) {
    const oldest = host.answers.keys().next()
    if (oldest.done) {
      break
    }
    host.answers.delete(oldest.value)
  }
  await settle(
    host,
    caller,
    params,
    result.status === 'switched'
      ? { status: 'succeeded', sessionId: params.envelope.sessionId }
      : {
          status: 'failed',
          code: 'agent_session_operation_invalid',
          message: `Operation ${params.envelope.clientOperationId} was answered ${result.status}.`,
          details: { reason: 'operationRefusedEarlier' }
        }
  )
}

/** Settles an operation as unknown when the switch threw past its point of no return. */
export async function recordHarnessSwitchUnknown(
  host: HarnessSwitchHost,
  caller: HarnessSwitchCaller,
  params: AgentSessionSwitchHarnessParams
): Promise<void> {
  await settle(host, caller, params, { status: 'unknown' })
}

async function recordHarnessSwitchRefusal(
  host: HarnessSwitchHost,
  caller: HarnessSwitchCaller,
  params: AgentSessionSwitchHarnessParams,
  refusal: AgentSessionWireRefusal
): Promise<void> {
  await settle(host, caller, params, {
    status: 'failed',
    code: refusal.code,
    message: refusal.message,
    ...(refusal.details ? { details: refusal.details } : {})
  })
}

async function settle(
  host: HarnessSwitchHost,
  caller: HarnessSwitchCaller,
  params: AgentSessionSwitchHarnessParams,
  outcome: Parameters<HarnessSwitchHost['deps']['store']['recordOperationOutcome']>[0]['outcome']
): Promise<void> {
  try {
    await host.deps.store.recordOperationOutcome({
      callerKey: caller.callerKey,
      operationId: params.envelope.clientOperationId,
      outcome
    })
  } catch (error) {
    host.deps.logger.warn('recording a harness switch outcome failed', {
      scope: 'harness-switch',
      sessionId: params.envelope.sessionId,
      operationId: params.envelope.clientOperationId,
      error
    })
  }
}
