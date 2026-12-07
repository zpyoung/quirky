// How each agent's tool calls read as the shared read-only policy's input.

import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'
import {
  brainstormToolDecision,
  type BrainstormToolInput,
  type BrainstormToolVerdict,
  type PeerToolInput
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

/**
 * The real location of an absolute path, resolving the deepest existing ancestor when the file is
 * not yet created. Throws when it cannot be judged: a dangling link would let a write land wherever
 * the link points.
 */
function realPathOfTarget(path: string): string {
  const remainder: string[] = []
  let probe = path
  for (;;) {
    try {
      return normalize(join(realpathSync(probe), ...remainder))
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      if ((code !== 'ENOENT' && code !== 'ENOTDIR') || dirname(probe) === probe) {
        throw error
      }
      if (lstatOrNull(probe)?.isSymbolicLink()) {
        throw error
      }
      remainder.unshift(basename(probe))
      probe = dirname(probe)
    }
  }
}

function lstatOrNull(path: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(path)
  } catch {
    return null
  }
}

/** Real paths for a write target; a path that cannot be resolved is left out so the policy denies it. */
function realPathsForWrite(
  gate: BrainstormReadOnlyGate,
  path: string | undefined
): Pick<BrainstormToolInput, 'path' | 'realPath' | 'realScratchDir'> {
  if (path === undefined || !isAbsolute(path)) {
    return {}
  }
  try {
    return {
      path,
      realPath: realPathOfTarget(path),
      realScratchDir: realPathOfTarget(gate.scratchDir)
    }
  } catch {
    return {}
  }
}

function gated(
  gate: BrainstormReadOnlyGate,
  tool: BrainstormToolInput['tool'],
  detail: Pick<BrainstormToolInput, 'path' | 'command'>
): BrainstormToolInput {
  const target =
    tool === 'edit' || tool === 'write'
      ? realPathsForWrite(gate, detail.path)
      : detail.path === undefined
        ? {}
        : { path: detail.path }
  return {
    tool,
    scratchDir: gate.scratchDir,
    sessionFolder: gate.sessionFolder,
    ...target,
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

/** A consult peer's Claude tools: only reading and searching, never a shell. */
export function peerInputFromClaudeTool(toolName: string): PeerToolInput {
  switch (toolName) {
    case 'Read':
      return { tool: 'read' }
    case 'Grep':
    case 'Glob':
      return { tool: 'search' }
    default:
      return { tool: 'other' }
  }
}

/** A consult peer's ACP tool call by `kind`; omp's bash arrives as `execute` with its command.
 *  Only `rawInput` names the command: a title is display text, not what runs. */
export function peerInputFromAcpToolCall(toolCall: BrainstormAcpToolCall): PeerToolInput {
  switch (toolCall.kind) {
    case 'read':
      return { tool: 'read' }
    case 'search':
      return { tool: 'search' }
    case 'edit':
    case 'delete':
    case 'move':
      return { tool: 'edit' }
    case 'execute': {
      const command = commandText(toolCall.rawInput)
      return command === undefined ? { tool: 'bash' } : { tool: 'bash', command }
    }
    case null:
    case undefined:
    default:
      return { tool: 'other' }
  }
}
