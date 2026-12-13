// Answers to a chat's approvals and clarifications. An answer goes only to the prompt the owner
// still offers, at the execution generation it offered it under, on the owner instance and epoch
// that offered it; anything else is refused here, before a byte is sent.

import { MercuryStalePromptError, type MercuryLive } from './mercury-chat-contract'
import type { MercuryChatUpdate, MercuryOpenPrompt } from './mercury-chat-projection'
import { MercuryRpcError } from './mercury-native-connection'
import type { MercuryStoredSession } from './mercury-session-store'

const STALE_REASONS = new Set(['prompt_stale', 'stale_generation', 'not_found'])

export type MercuryAnswerChat = {
  readonly record: MercuryStoredSession
  /** The live connection, only while the chat is attached on it. */
  attachedLive(): MercuryLive | null
  sessionId(): string
  openPrompts(): MercuryOpenPrompt[]
  /** Closes a prompt the owner no longer holds, in the view. */
  withdraw(promptId: string): MercuryChatUpdate[]
  handle(updates: MercuryChatUpdate[]): void
  save(): Promise<void>
}

export async function respondToMercuryApproval(
  chat: MercuryAnswerChat,
  promptId: string,
  choice: 'once' | 'deny'
): Promise<void> {
  const { live, prompt } = livePrompt(chat, promptId, 'approval')
  if (!prompt.choices.includes(choice)) {
    throw new Error('Mercury did not offer that choice.')
  }
  await answer(chat, live, promptId, 'approval.respond', {
    session_id: chat.sessionId(),
    prompt_id: promptId,
    execution_generation: prompt.executionGeneration,
    choice
  })
}

export async function answerMercuryClarification(
  chat: MercuryAnswerChat,
  promptId: string,
  text: string
): Promise<void> {
  const { live, prompt } = livePrompt(chat, promptId, 'clarification')
  await answer(chat, live, promptId, 'clarify.respond', {
    session_id: chat.sessionId(),
    request_id: promptId,
    execution_generation: prompt.executionGeneration,
    answer: text
  })
}

function livePrompt(
  chat: MercuryAnswerChat,
  promptId: string,
  kind: MercuryOpenPrompt['kind']
): { live: MercuryLive; prompt: MercuryOpenPrompt } {
  const live = chat.attachedLive()
  const stored = chat.record.prompts.find((entry) => entry.promptId === promptId)
  const prompt = chat.openPrompts().find((entry) => entry.promptId === promptId)
  if (
    !live ||
    !stored ||
    !prompt ||
    prompt.kind !== kind ||
    stored.authorityEpoch !== live.lease.authorityEpoch ||
    stored.instanceId !== live.lease.instanceId ||
    stored.executionGeneration !== prompt.executionGeneration
  ) {
    throw new MercuryStalePromptError()
  }
  return { live, prompt }
}

async function answer(
  chat: MercuryAnswerChat,
  live: MercuryLive,
  promptId: string,
  method: string,
  params: Record<string, unknown>
): Promise<void> {
  try {
    await live.connection.request(method, params)
  } catch (error) {
    if (error instanceof MercuryRpcError && error.reason && STALE_REASONS.has(error.reason)) {
      chat.handle(chat.withdraw(promptId))
      chat.record.prompts = chat.record.prompts.filter((entry) => entry.promptId !== promptId)
      await chat.save()
      throw new MercuryStalePromptError()
    }
    throw error
  }
}
