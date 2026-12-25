// Finds and replaces the text of tool results in a request body, in every format Pi-Bolt speaks,
// and proves that nothing else changed.

import { list, member, text } from './pi-event-values'
import { requestMessages, withRequestMessages } from './request-parts'

type ToolPart = { kind: 'call' | 'result'; id: string | null; name: string | null }
type ToolResult = ToolPart & {
  /** Where the message that holds it stands in the conversation. */
  message: number
  /** Null for a result that is more than one plain text. */
  text: string | null
  write(text: string): void
}

/** The one text of a tool result, or how to change it. */
type TextSlot = { holder: object; key: string }

function slotIn(holder: unknown, key: string): TextSlot | null {
  const value = member(holder, key)
  if (typeof holder !== 'object' || holder === null) {
    return null
  }
  if (typeof value === 'string') {
    return { holder, key }
  }
  const [only, ...more] = list(value)
  const type = member(only, 'type')
  return more.length === 0 && (type === undefined || type === 'text')
    ? typeof only === 'object' && only !== null && text(member(only, 'text')) !== undefined
      ? { holder: only, key: 'text' }
      : null
    : null
}

const named = (value: unknown): string | null => text(value) ?? null

function call(id: unknown, name: unknown): ToolPart {
  return { kind: 'call', id: named(id), name: named(name) }
}

function result(message: number, id: unknown, name: unknown, slot: TextSlot | null): ToolResult {
  return {
    kind: 'result',
    id: named(id),
    name: named(name),
    message,
    text: slot && (text(member(slot.holder, slot.key)) ?? null),
    write: (next) => {
      if (slot) {
        Reflect.set(slot.holder, slot.key, next)
      }
    }
  }
}

/** The calls and results of one message, or of one item where a format has no messages. */
function partsOf(message: unknown, at: number): (ToolPart | ToolResult)[] {
  const type = member(message, 'type')
  if (type === 'function_call') {
    return [call(member(message, 'call_id'), member(message, 'name'))]
  }
  if (type === 'function_call_output') {
    return [result(at, member(message, 'call_id'), null, slotIn(message, 'output'))]
  }
  const role = member(message, 'role')
  if (role === 'tool' || role === 'toolResult') {
    const id = member(message, 'tool_call_id') ?? member(message, 'toolCallId')
    const name = member(message, 'name') ?? member(message, 'toolName')
    return [result(at, id, name, slotIn(message, 'content'))]
  }
  const calls = [...list(member(message, 'tool_calls')), ...list(member(message, 'toolCalls'))]
  const blocks = [...list(member(message, 'content')), ...list(member(message, 'parts'))]
  return [
    ...calls.map((one) => call(member(one, 'id'), member(member(one, 'function'), 'name'))),
    ...blocks.flatMap((block) => {
      const blockType = member(block, 'type')
      if (blockType === 'tool_use' || blockType === 'toolCall') {
        return [call(member(block, 'id'), member(block, 'name'))]
      }
      if (blockType === 'tool_result') {
        return [result(at, member(block, 'tool_use_id'), null, slotIn(block, 'content'))]
      }
      const googleCall = member(block, 'functionCall')
      const googleResult = member(block, 'functionResponse')
      const bedrockCall = member(block, 'toolUse')
      const bedrockResult = member(block, 'toolResult')
      if (googleCall !== undefined) {
        return [call(member(googleCall, 'id'), member(googleCall, 'name'))]
      }
      if (googleResult !== undefined) {
        const response = member(googleResult, 'response')
        const slot = slotIn(response, 'output') ?? slotIn(response, 'error')
        return [result(at, member(googleResult, 'id'), member(googleResult, 'name'), slot)]
      }
      if (bedrockCall !== undefined) {
        return [call(member(bedrockCall, 'toolUseId'), member(bedrockCall, 'name'))]
      }
      return bedrockResult === undefined
        ? []
        : [result(at, member(bedrockResult, 'toolUseId'), null, slotIn(bedrockResult, 'content'))]
    })
  ]
}

const isResult = (part: ToolPart | ToolResult): part is ToolResult => part.kind === 'result'

function toolParts(payload: unknown): (ToolPart | ToolResult)[] {
  return requestMessages(payload).flatMap(partsOf)
}

/** Every tool result of a request in order, each named by its call. */
export function toolResults(payload: unknown): ToolResult[] {
  const names = new Map<string, string | null>()
  return toolParts(payload).flatMap((part) => {
    if (!isResult(part)) {
      names.set(part.id ?? '', part.name)
      return []
    }
    return [{ ...part, name: part.name ?? names.get(part.id ?? '') ?? null }]
  })
}

/** Whether each result answers one earlier call. A request that holds only the newest part of a
 *  conversation doesn't pass, because the rest of it is out of reach. */
function areResultsPaired(payload: unknown): boolean {
  const open: ToolPart[] = []
  return toolParts(payload).every((part) => {
    if (!isResult(part)) {
      open.push(part)
      return true
    }
    // Google may name a call only by its tool.
    const at = open.findIndex(({ id, name }) =>
      part.id === null ? id === null && name === part.name : id === part.id
    )
    return at !== -1 && open.splice(at, 1).length === 1
  })
}

/** `payload` with new text in some of its tool results, by their place in `toolResults`. Null when
 *  the outcome is anything but that request with those texts shorter. */
export function withToolResults(
  payload: unknown,
  replacements: ReadonlyMap<number, string>
): unknown {
  const messages = requestMessages(payload)
  const reduced = withRequestMessages(payload, structuredClone(messages))
  const targets = toolResults(reduced)
  for (const [at, next] of replacements) {
    targets[at]?.write(next)
  }

  const restored = withRequestMessages(payload, structuredClone(requestMessages(reduced)))
  const originals = toolResults(payload)
  const changed = toolResults(restored)
  const isShorter = [...replacements].every(([at, next]) => {
    const original = originals[at]?.text ?? ''
    const isWritten = changed[at]?.text === next
    changed[at]?.write(original)
    return isWritten && next.trim().length > 0 && next.length < original.length
  })
  return isShorter &&
    areResultsPaired(payload) &&
    areResultsPaired(reduced) &&
    JSON.stringify(requestMessages(restored)) === JSON.stringify(messages)
    ? reduced
    : null
}

const PROVIDER_STATE = ['context_management', 'previous_response_id', 'previousResponseId']

/** Whether a request carries a conversation its provider compacted, or refers to one it keeps. */
export function hasProviderCompaction(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  if (Array.isArray(value)) {
    return value.some(hasProviderCompaction)
  }
  const type = member(value, 'type')
  return (
    (typeof type === 'string' && /compaction/i.test(type)) ||
    Object.entries(value).some(
      ([key, part]) =>
        (PROVIDER_STATE.includes(key) && part !== null && part !== undefined) ||
        hasProviderCompaction(part)
    )
  )
}
