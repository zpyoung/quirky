// How one Mercury fact reads as a journal row Quirky's chat renders: receipts, prompts, turns,
// assistant text, tool calls and notices. Every row id comes from an owner identity, so writing a
// row again revises it.

import type {
  AgentJournalApprovalItem,
  AgentJournalItemBody,
  AgentJournalPromptOption,
  AgentJournalQuestionItem,
  AgentJournalResolution,
  AgentJournalTurnLifecycleState,
  AgentJournalTurnOutcome
} from '../../shared/agent-session-journal-types'
import {
  boundInlineText,
  boundPayload
} from '../native-chat/agent-session-journal/journal-payload-bounds'
import { isRecord } from './mercury-owner-control'

/** Assistant text one segment keeps; the owner caps prompts at 256 KiB and replies stay below. */
export const MESSAGE_TEXT_LIMITS = { inlineHeadBytes: 512 * 1024 }
const STATUS_TEXT_LIMITS = { inlineHeadBytes: 2 * 1024 }
const TOOL_OUTPUT_LIMITS = { inlineHeadBytes: 64 * 1024 }
const MAX_CHOICES = 32

export type MercuryChatItem = { itemId: string; turnId: string | null; body: AgentJournalItemBody }

export type MercuryCursor = { lastSequence: number; replayEpoch: string }

export type MercuryOpenPrompt = {
  promptId: string
  kind: 'approval' | 'clarification'
  admissionId: string | null
  executionGeneration: number
  choices: string[]
}

export type MercuryPromptBody = AgentJournalApprovalItem | AgentJournalQuestionItem

/** A receipt as `prompt.submit`, `prompt.receipt` and `prompt.cancel` return it. */
export type MercuryReceipt = {
  admissionId: string
  status: 'queued' | 'started' | 'parked' | 'unknown' | 'terminal'
  outcome: string | null
  executionGeneration: number
  authorityEpoch: number
  sequence: number | null
  resultText: string | null
  unknownExecution: boolean
}

export type MercuryTurnEnding = {
  state: AgentJournalTurnLifecycleState
  outcome?: AgentJournalTurnOutcome
}

/** Reads a receipt; a malformed one is null, and an unknown status reads as `unknown`. */
export function readMercuryReceipt(value: unknown): MercuryReceipt | null {
  if (!isRecord(value) || typeof value.admission_id !== 'string' || value.admission_id === '') {
    return null
  }
  const result = isRecord(value.result) ? value.result : null
  return {
    admissionId: value.admission_id,
    status: receiptStatus(value.status),
    outcome: textField(value, 'outcome'),
    executionGeneration: integerField(value, 'execution_generation') ?? 0,
    authorityEpoch: integerField(value, 'authority_epoch') ?? 0,
    sequence: integerField(value, 'sequence'),
    resultText: result ? textField(result, 'text') : null,
    unknownExecution: result?.unknown_execution === true
  }
}

/** A prompt as `approval.request`, `clarify.request` or a resume's `prompts` row carries it. */
export function readMercuryPrompt(
  value: unknown,
  admissionId: string | null,
  fallbackGeneration: number | null
): MercuryOpenPrompt | null {
  if (!isRecord(value)) {
    return null
  }
  const kind =
    value.kind === 'clarification' ? 'clarification' : value.kind === 'approval' ? 'approval' : null
  const promptId =
    kind === 'approval'
      ? (textField(value, 'prompt_id') ?? textField(value, 'request_id'))
      : textField(value, 'request_id')
  const generation = integerField(value, 'execution_generation') ?? fallbackGeneration
  if (!kind || !promptId || generation === null) {
    return null
  }
  const choices = Array.isArray(value.choices)
    ? value.choices
        .filter((choice): choice is string => typeof choice === 'string')
        .slice(0, MAX_CHOICES)
    : []
  return {
    promptId,
    kind,
    admissionId: textField(value, 'admission_id') ?? admissionId,
    executionGeneration: generation,
    choices:
      kind === 'approval'
        ? choices.filter((choice) => choice === 'once' || choice === 'deny')
        : choices
  }
}

export function receiptEnding(
  receipt: MercuryReceipt,
  cancelRequested: boolean
): MercuryTurnEnding {
  if (receipt.outcome === 'cancelled') {
    return { state: 'interrupted', outcome: 'cancellation' }
  }
  return completionEnding(receipt.outcome, cancelRequested)
}

/** An interruption counts as a cancellation only when Quirky asked for it. */
export function completionEnding(
  status: string | null,
  cancelRequested: boolean
): MercuryTurnEnding {
  switch (status) {
    case 'complete':
      return { state: 'completed', outcome: 'success' }
    case 'error':
      return { state: 'completed', outcome: 'failure' }
    case 'interrupted':
    case 'cancelled':
      return cancelRequested
        ? { state: 'interrupted', outcome: 'cancellation' }
        : { state: 'interrupted' }
    default:
      return { state: 'completed' }
  }
}

export function approvalBody(
  prompt: MercuryOpenPrompt,
  payload: Record<string, unknown>
): AgentJournalApprovalItem {
  const tool = textField(payload, 'tool_name') ?? 'a tool'
  const command = textField(payload, 'command')
  return {
    kind: 'approval',
    title: `Allow ${tool}?`,
    displayName: tool,
    description: textField(payload, 'description') ?? undefined,
    detail: command ? boundInlineText(command, STATUS_TEXT_LIMITS).text : null,
    options: prompt.choices.map(approvalOption),
    resolution: pendingResolution()
  }
}

export function clarificationBody(
  prompt: MercuryOpenPrompt,
  payload: Record<string, unknown>
): AgentJournalQuestionItem {
  return {
    kind: 'question',
    question: boundInlineText(textField(payload, 'question') ?? '', STATUS_TEXT_LIMITS).text,
    options: choiceOptions(prompt.choices),
    freeTextQuestionId: prompt.promptId,
    resolution: pendingResolution()
  }
}

/** The row a prompt restored from a snapshot shows; its original request was not replayed. */
export function restoredPromptBody(prompt: MercuryOpenPrompt): MercuryPromptBody {
  return prompt.kind === 'approval'
    ? {
        kind: 'approval',
        title: 'Allow this tool call?',
        detail: null,
        options: prompt.choices.map(approvalOption),
        resolution: pendingResolution()
      }
    : {
        kind: 'question',
        question: 'Mercury is waiting for your answer.',
        options: choiceOptions(prompt.choices),
        freeTextQuestionId: prompt.promptId,
        resolution: pendingResolution()
      }
}

export function promptRow(
  prompt: MercuryOpenPrompt,
  body: MercuryPromptBody,
  resolution?: AgentJournalResolution
): MercuryChatItem {
  return {
    itemId: `mercury:prompt:${prompt.promptId}`,
    turnId: prompt.admissionId,
    body: resolution ? { ...body, resolution } : body
  }
}

export function turnRow(
  admissionId: string,
  state: AgentJournalTurnLifecycleState,
  times: { startedAt?: number; now: number },
  outcome?: AgentJournalTurnOutcome
): MercuryChatItem {
  return {
    itemId: `mercury:${admissionId}:turn`,
    turnId: admissionId,
    body: {
      kind: 'turn',
      turnId: admissionId,
      state,
      ...(outcome ? { outcome } : {}),
      ...(times.startedAt === undefined ? {} : { startedAt: times.startedAt }),
      ...(state === 'running' || state === 'unverifiable' ? {} : { completedAt: times.now })
    }
  }
}

export function messageRow(
  admissionId: string,
  segment: number,
  text: string,
  completedAt: number | null
): MercuryChatItem {
  return {
    itemId: `mercury:${admissionId}:message:${segment}`,
    turnId: admissionId,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: boundInlineText(text, MESSAGE_TEXT_LIMITS).text }],
      state: completedAt === null ? 'running' : 'completed',
      ...(completedAt === null ? {} : { completedAt })
    }
  }
}

export function statusRow(
  itemId: string,
  turnId: string | null,
  text: string,
  tone: 'info' | 'warning' | 'error'
): MercuryChatItem {
  return {
    itemId,
    turnId,
    body: { kind: 'status', tone, text: boundInlineText(text, STATUS_TEXT_LIMITS).text }
  }
}

export function toolRow(
  toolId: string,
  turnId: string | null,
  call: { name: string; input: unknown },
  resultText: string | null
): MercuryChatItem {
  return {
    itemId: `mercury:tool:${toolId}`,
    turnId,
    body: {
      kind: 'tool-call',
      name: call.name,
      input: call.input,
      callId: toolId,
      state: resultText === null ? 'running' : 'completed',
      ...(resultText === null ? {} : { output: boundPayload(resultText, TOOL_OUTPUT_LIMITS) })
    }
  }
}

export function textField(value: Record<string, unknown>, key: string): string | null {
  const field = value[key]
  return typeof field === 'string' ? field : null
}

export function integerField(value: Record<string, unknown>, key: string): number | null {
  const field = value[key]
  return Number.isSafeInteger(field) ? Number(field) : null
}

/** A status this build does not know proves nothing, so it reads as `unknown`. */
function receiptStatus(value: unknown): MercuryReceipt['status'] {
  switch (value) {
    case 'queued':
      return 'queued'
    case 'started':
      return 'started'
    case 'parked':
      return 'parked'
    case 'terminal':
      return 'terminal'
    default:
      return 'unknown'
  }
}

function approvalOption(choice: string): AgentJournalPromptOption {
  return choice === 'once'
    ? { id: 'once', label: 'Allow once', intent: 'allow' }
    : { id: choice, label: choice === 'deny' ? 'Deny' : choice, intent: 'deny' }
}

function choiceOptions(choices: readonly string[]): AgentJournalPromptOption[] {
  return choices.map((choice, index) => ({ id: `choice-${index}`, label: choice }))
}

function pendingResolution(): AgentJournalResolution {
  return { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
}
