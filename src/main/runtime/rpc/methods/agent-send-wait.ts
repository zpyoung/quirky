import { setTimeout as delay } from 'node:timers/promises'
import {
  AGENT_WAIT_DEFAULT_MS,
  AgentSendResultSchema,
  type AgentWaitResult,
  type AgentWaitVerdict,
  type ChatAgentSendReceipt,
  type TerminalAgentSendReceipt
} from '../../../../shared/agent-send-wait-contract'
import {
  AgentSendParams,
  AgentTerminalSessionParams,
  AgentWaitParams
} from '../../../../shared/rpc-contract/agent-send-wait-params'
import type { MutationReceiptRow } from '../../orchestration/types'
import { clearedInto } from '../../orchestration/structured-session-lineage'
import { defineMethod, type RpcContext } from '../core'
import { agentSendCallerFingerprint } from '../orchestration-mutation-receipt'
import { sendToAgent } from './agent-send'
import { readTerminalAgentSession } from './agent-terminal-session-query'
import { readAgentChatSendVerdict } from './agent-chat-send-verdict'
import { requireInstalledStructuredHost } from './structured-agent-session-gate'

const CHAT_WAIT_POLL_MS = 300
const TERMINAL_FENCE_ERRORS: Readonly<Record<string, true>> = {
  terminal_handle_stale: true,
  terminal_gone: true,
  terminal_exited: true,
  terminal_not_writable: true
}

export const AGENT_SEND_WAIT_METHODS = [
  defineMethod({
    name: 'agent.send',
    permission: 'workspace',
    params: AgentSendParams,
    handler: sendToAgent
  }),
  defineMethod({
    name: 'agent.terminalSession',
    permission: 'workspace',
    params: AgentTerminalSessionParams,
    handler: readTerminalAgentSession
  }),
  defineMethod({
    name: 'agent.wait',
    permission: 'workspace',
    params: AgentWaitParams,
    handler: waitForAgentSend
  })
]

async function waitForAgentSend(
  params: { requestId: string; timeoutMs?: number },
  ctx: RpcContext
): Promise<AgentWaitResult> {
  const { requestId } = params
  const deadline = Date.now() + (params.timeoutMs ?? AGENT_WAIT_DEFAULT_MS)
  const db = ctx.runtime.getExistingOrchestrationDb()
  const fingerprint =
    db &&
    agentSendCallerFingerprint(
      ctx.authenticatedCallerFingerprint ?? db.getOrCreateLocalMutationCallerFingerprint(),
      ctx.orchestrationCaller?.quirkySessionId
    )
  const row = fingerprint && db ? db.getMutationReceipt(fingerprint, requestId) : undefined
  if (!db || !row || row.method !== 'agent.send') {
    return { requestId, status: 'unproven', reason: 'receipt_unavailable' }
  }
  if (row.state !== 'completed') {
    return { requestId, status: 'unproven', reason: 'admission_unknown' }
  }
  const result = parseReceipt(row)
  if (!result) {
    return { requestId, status: 'unproven', reason: 'receipt_unreadable' }
  }
  if (result.status === 'refused') {
    return { requestId, status: 'refused', reason: 'send_refused', message: result.message }
  }
  const { receipt } = result
  const saveTerminalEvidence = (terminal: TerminalAgentSendReceipt['terminal']) => {
    db.completeMutationReceipt({
      callerFingerprint: row.caller_fingerprint,
      requestId,
      method: row.method,
      payloadHash: row.payload_hash,
      receipt: JSON.stringify({ ...result, receipt: { ...receipt, terminal } })
    })
  }
  const verdict =
    receipt.kind === 'chat'
      ? await waitForChat(ctx, receipt, deadline)
      : await waitForTerminal(ctx, receipt, deadline, saveTerminalEvidence)
  return { requestId, quirkySessionId: receipt.quirkySessionId, ...verdict }
}

function parseReceipt(row: MutationReceiptRow) {
  if (!row.receipt) {
    return null
  }
  try {
    const parsed = AgentSendResultSchema.safeParse(JSON.parse(row.receipt))
    if (
      !parsed.success ||
      (parsed.data.status === 'accepted' && parsed.data.receipt.requestId !== row.request_id)
    ) {
      return null
    }
    return parsed.data
  } catch {
    return null
  }
}

async function waitForChat(
  ctx: RpcContext,
  receipt: ChatAgentSendReceipt,
  deadline: number
): Promise<AgentWaitVerdict> {
  const { sessionId } = receipt.chat
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  try {
    const journal = await host.conversationJournal(sessionId)
    let verdict: AgentWaitVerdict = { status: 'unproven', reason: 'request_aborted' }
    let sequence = -1
    let queueRevision = -1
    while (!ctx.signal?.aborted) {
      const record = host.deps.store.getRecord(sessionId)
      if (!record || clearedInto(record)) {
        return { status: 'fenced', reason: 'session_replaced' }
      }
      const cursor = journal.cursor()
      const revision = journal.queuedMessages.revision()
      if (
        cursor.sequence !== sequence ||
        queueRevision !== revision ||
        cursor.epoch !== receipt.chat.epoch
      ) {
        verdict = readAgentChatSendVerdict(journal, receipt)
        sequence = cursor.sequence
        queueRevision = revision
      }
      const remaining = deadline - Date.now()
      if (verdict.status !== 'timed_out' || remaining <= 0) {
        return verdict
      }
      await delay(Math.min(remaining, CHAT_WAIT_POLL_MS), undefined, { signal: ctx.signal })
    }
    return verdict
  } catch {
    if (ctx.signal?.aborted) {
      return { status: 'unproven', reason: 'request_aborted' }
    }
    if (!host.deps.store.getRecord(sessionId)) {
      return { status: 'fenced', reason: 'session_replaced' }
    }
    return { status: 'unproven', reason: 'journal_unreadable' }
  }
}

async function waitForTerminal(
  ctx: RpcContext,
  receipt: TerminalAgentSendReceipt,
  deadline: number,
  saveEvidence: (terminal: TerminalAgentSendReceipt['terminal']) => void
): Promise<AgentWaitVerdict> {
  const { runtime, signal } = ctx
  const { handle, idleObserved } = receipt.terminal
  let { prompt } = receipt.terminal
  if (idleObserved) {
    return { status: 'done', outcome: 'idle' }
  }
  const fenced = () => !runtime.matchesTerminalAgentSession(handle, receipt.quirkySessionId)
  let stage: 'submitted' | 'turn_running' = 'submitted'
  try {
    if (fenced()) {
      return { status: 'fenced', reason: 'process_replaced' }
    }
    const binding = runtime.getTerminalPromptRequestBinding(handle)
    if (
      binding.processIncarnation !== prompt.processIncarnation ||
      binding.generation !== prompt.generation
    ) {
      return { status: 'fenced', reason: 'process_replaced' }
    }
    if (prompt.observation === 'unsupported' || prompt.provider === 'old-host') {
      return { status: 'unproven', reason: 'terminal_observation_unsupported' }
    }
    if (!prompt.stages.includes('turn_started')) {
      prompt = await runtime.observeTerminalAgentPrompt(
        handle,
        prompt,
        Math.max(0, deadline - Date.now()),
        signal
      )
      if (fenced() || prompt.observation === 'incarnation_replaced') {
        return { status: 'fenced', reason: 'process_replaced' }
      }
      if (!prompt.stages.includes('turn_started')) {
        return {
          status: 'timed_out',
          stage,
          ...(prompt.observation === 'permission' ? { blockedOn: 'permission' as const } : {})
        }
      }
      saveEvidence({ handle, prompt })
    }
    stage = 'turn_running'
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      return { status: 'timed_out', stage }
    }
    const idle = await runtime.waitForTerminal(handle, {
      condition: 'tui-idle',
      timeoutMs: remaining,
      signal
    })
    if (fenced() || idle.status === 'exited') {
      return { status: 'fenced', reason: 'process_replaced' }
    }
    if (!idle.satisfied) {
      return {
        status: 'timed_out',
        stage,
        ...(idle.blockedReason ? { blockedOn: 'input' as const } : {})
      }
    }
    saveEvidence({ handle, prompt, idleObserved: true })
    return { status: 'done', outcome: 'idle' }
  } catch (error) {
    const code = error instanceof Error ? error.message : undefined
    if (code && Object.hasOwn(TERMINAL_FENCE_ERRORS, code)) {
      return { status: 'fenced', reason: 'process_replaced' }
    }
    if (code === 'timeout') {
      return { status: 'timed_out', stage }
    }
    return {
      status: 'unproven',
      reason: signal?.aborted ? 'request_aborted' : 'terminal_observation_unavailable'
    }
  }
}
