import type { Context } from '@quirky/plugin-sdk'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import { millisecondsOf } from '../reviews/chat-review'
import type { LaunchReply, TrialProgress } from './trial-ports'

type Sessions = Context['sessions']
export type LaunchedChat = Extract<Awaited<ReturnType<Sessions['readChat']>>, { found: true }>

/** Refusals after which this send can never start: retrying would only wait out the reservation. */
const PERMANENT_REFUSALS = new Set([
  'scope_denied',
  'limit_unsupported',
  'model_unpriced',
  'access_unsupported',
  'chat_unsupported',
  'agent_unavailable'
])

export const refused = (reason: DecisionReason, isUnavailable: boolean): LaunchReply => ({
  status: 'not-started',
  reason,
  isUnavailable
})

/** The host's own refusal. A reused ID can belong to a chat that did start. */
export const refusedByHost = (code: string, operationId: string): LaunchReply =>
  code === 'operation_reused'
    ? { status: 'unknown' }
    : refused(decisionReason(code, operationId), !PERMANENT_REFUSALS.has(code))

/** Finds a chat whose start was never answered. */
export async function findLaunchedChat(
  hosts: Pick<Sessions, 'receipt'>,
  projectKey: string,
  operationId: string
): Promise<LaunchReply | { status: 'missing' }> {
  const receipt = await hosts.receipt({ projectKey, operationId }).catch(() => null)
  if (receipt?.state === 'missing') {
    return { status: 'missing' }
  }
  return receipt?.state === 'started'
    ? { status: 'started', reference: receipt.sessionId }
    : { status: 'unknown' }
}

const costOf = ({ cost }: LaunchedChat) =>
  cost.micros === null ? null : { currency: 'USD', micros: cost.micros }

export function chatDurationMs({ startedAt, endedAt }: LaunchedChat): number | null {
  const start = millisecondsOf(startedAt)
  const end = millisecondsOf(endedAt)
  return start === null || end === null ? null : Math.max(0, end - start)
}

export const chatRunning = (
  chat: LaunchedChat,
  now: number
): Extract<TrialProgress, { status: 'running' }> => ({
  status: 'running',
  startedAt: millisecondsOf(chat.startedAt) ?? now,
  cost: costOf(chat)
})

/** What a chat that still has work to do says about it, or null once its turn is over. */
export function unfinishedChat(
  chat: LaunchedChat,
  now: number
): Exclude<TrialProgress, { status: 'ended' }> | null {
  const { state, newestTurn } = chat
  if (state === 'unverifiable') {
    return { status: 'unknown' }
  }
  const isWorking =
    state === 'starting' ||
    state === 'working' ||
    state === 'waiting' ||
    newestTurn?.outcome === 'running' ||
    (state === 'idle' && newestTurn === null)
  return isWorking ? chatRunning(chat, now) : null
}

export const endedChat = (chat: LaunchedChat): Extract<TrialProgress, { status: 'ended' }> => ({
  status: 'ended',
  cost: costOf(chat),
  quality: chat.cost.quality,
  activeMs: chatDurationMs(chat),
  isFinal: chat.cost.isComplete
})

/** The chat after its agent has provably left, or null while it may still be there. */
export async function stopLaunchedChat(
  hosts: Pick<Sessions, 'stop' | 'readChat'>,
  input: { operationId: string; projectKey: string; sessionId: string }
): Promise<LaunchedChat | null> {
  await hosts.stop(input).catch(() => null)
  const { projectKey, sessionId } = input
  const chat = await hosts.readChat({ projectKey, sessionId }).catch(() => null)
  return chat?.found && chat.agentEnded ? chat : null
}
