// How each agent's tool calls read as the shared read-only policy's input.

import {
  brainstormToolDecision,
  type BrainstormToolInput,
  type BrainstormToolVerdict
} from '../../../shared/agent-session-brainstorm/brainstorm-read-only-policy'
import type {
  RequestPermissionRequest,
  RequestPermissionResponse
} from '../../acp/generated/acp-protocol.generated'
import type { BrainstormReadOnlyGate } from './brainstorm-read-only-gate'

function textField(input: unknown, key: string): string | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return undefined
  }
  const value = Object.entries(input).find(([name]) => name === key)?.[1]
  return typeof value === 'string' ? value : undefined
}

function commandText(raw: unknown): string | undefined {
  const command =
    typeof raw === 'object' && raw !== null
      ? Object.entries(raw).find(([name]) => name === 'command')?.[1]
      : undefined
  if (typeof command === 'string') {
    return command
  }
  return Array.isArray(command) && command.every((part) => typeof part === 'string')
    ? command.join(' ')
    : undefined
}

function gated(
  gate: BrainstormReadOnlyGate,
  tool: BrainstormToolInput['tool'],
  detail: Pick<BrainstormToolInput, 'path' | 'command'>
): BrainstormToolInput {
  return {
    tool,
    scratchDir: gate.scratchDir,
    sessionFolder: gate.sessionFolder,
    ...(detail.path === undefined ? {} : { path: detail.path }),
    ...(detail.command === undefined ? {} : { command: detail.command })
  }
}

/** Claude's file tools name their target in `file_path` (`notebook_path` for a notebook). */
export function brainstormInputFromClaudeTool(
  gate: BrainstormReadOnlyGate,
  toolName: string,
  input: unknown
): BrainstormToolInput {
  switch (toolName) {
    case 'Edit':
    case 'MultiEdit':
      return gated(gate, 'edit', { path: textField(input, 'file_path') })
    case 'Write':
      return gated(gate, 'write', { path: textField(input, 'file_path') })
    case 'NotebookEdit':
      return gated(gate, 'edit', { path: textField(input, 'notebook_path') })
    case 'Bash':
      return gated(gate, 'bash', { command: textField(input, 'command') })
    default:
      return gated(gate, 'other', {})
  }
}

export type BrainstormAcpToolCall = {
  kind?: string | null
  title?: string | null
  locations?: readonly { path: string }[] | null
  rawInput?: unknown
}

/** An ACP tool call's `kind` decides: edits, deletes and moves act on their first location. */
export function brainstormInputFromAcpToolCall(
  gate: BrainstormReadOnlyGate,
  toolCall: BrainstormAcpToolCall
): BrainstormToolInput {
  const { kind } = toolCall
  if (kind === 'edit' || kind === 'delete' || kind === 'move') {
    return gated(gate, 'edit', { path: toolCall.locations?.[0]?.path })
  }
  if (kind === 'execute') {
    return gated(gate, 'bash', {
      command: commandText(toolCall.rawInput) ?? toolCall.title ?? undefined
    })
  }
  return gated(gate, 'other', {})
}

/**
 * The answer a read-only brainstorm gives an ACP permission request, or null to leave it to the
 * agent's normal approval path. A deny the request offers no way to refuse is a cancel.
 */
export function brainstormAcpResponse(
  gate: BrainstormReadOnlyGate,
  request: RequestPermissionRequest
): { response: RequestPermissionResponse; verdict: Exclude<BrainstormToolVerdict, 'ask'> } | null {
  const verdict = brainstormToolDecision(brainstormInputFromAcpToolCall(gate, request.toolCall))
  if (verdict === 'ask') {
    return null
  }
  const wanted = verdict === 'allow' ? 'allow_once' : 'reject_once'
  const option = request.options.find((each) => each.kind === wanted)
  if (option) {
    return { response: { outcome: { outcome: 'selected', optionId: option.optionId } }, verdict }
  }
  return verdict === 'deny' ? { response: { outcome: { outcome: 'cancelled' } }, verdict } : null
}
