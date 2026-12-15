// What a relayed Anthropic Messages call may carry and what the upstream answer means: the
// exact fields a request may send, the provider state an error implies, and the usage reported.

import type { Transform } from 'node:stream'
import type { MercuryProviderFault } from '../../shared/mercury-profiles'
import { MERCURY_MAX_OUTPUT_TOKENS, type MercuryObservedUsage } from './mercury-spend-gate'
import {
  classifyProviderFault,
  collectBlockTypes,
  createUsageMeter,
  formatSanitizedProviderError,
  isPlainObject,
  parseJsonObject,
  readPositiveNumber,
  type ParsedWireBody
} from './mercury-provider-wire'

/** Top-level Messages fields the pinned gateway sends; any other field is refused. */
const ALLOWED_FIELDS = new Set([
  'model',
  'system',
  'messages',
  'max_tokens',
  'stream',
  'tools',
  'tool_choice',
  'temperature',
  'top_p',
  'top_k',
  'stop_sequences',
  'thinking',
  'output_config',
  'metadata'
])

/** `shape` is null when nothing bounds what the request could bill. */
export type MessagesBody = ParsedWireBody

/** The request re-serialized from exactly the fields it may carry, or why it was refused. */
export function parseMessagesBody(raw: Buffer, model: string): MessagesBody | string {
  const parsed = parseJsonObject(raw)
  if ('error' in parsed) {
    return parsed.error
  }
  const fields = Object.entries(parsed.value)
  const unknown = fields.find(([key]) => !ALLOWED_FIELDS.has(key))
  if (unknown) {
    return `Mercury may not send the ${unknown[0]} field.`
  }
  const body = Object.fromEntries(fields)
  if (body.model !== model) {
    return 'This profile may call only the model you chose for it.'
  }
  const maxTokens = body.max_tokens
  if (
    typeof maxTokens !== 'number' ||
    !Number.isInteger(maxTokens) ||
    maxTokens < 1 ||
    maxTokens > MERCURY_MAX_OUTPUT_TOKENS
  ) {
    return `max_tokens must be a whole number up to ${MERCURY_MAX_OUTPUT_TOKENS}.`
  }
  if (!Array.isArray(body.messages)) {
    return 'messages must be a list.'
  }
  if (body.stream !== undefined && typeof body.stream !== 'boolean') {
    return 'stream must be true or false.'
  }
  // the pinned gateway sends null when a turn has no tools
  if (body.tools !== undefined && body.tools !== null && !Array.isArray(body.tools)) {
    return 'tools must be a list.'
  }
  const text = JSON.stringify(body)
  const blocks = contentBlockTypes(body.system, body.messages)
  const unsafeTools = Array.isArray(body.tools) && body.tools.some((tool) => !isClientTool(tool))
  const unbounded =
    // a server tool bills per use beyond tokens, and a document's pages bill beyond its bytes
    unsafeTools || blocks.some((type) => type === 'document' || type === 'container_upload')
  return {
    text,
    stream: body.stream === true,
    maxTokens,
    unsafeTools,
    shape: unbounded
      ? null
      : {
          requestBytes: Buffer.byteLength(text),
          maxOutputTokens: maxTokens,
          imageBlocks: blocks.filter((type) => type === 'image').length
        }
  }
}

function isClientTool(tool: unknown): boolean {
  if (!isPlainObject(tool)) {
    return false
  }
  const type = tool.type
  return type === undefined || type === 'custom'
}

/** The type of every content block in the system prompt and messages, tool results included. */
function contentBlockTypes(system: unknown, messages: unknown[]): string[] {
  const types: string[] = []
  collectBlockTypes(system, types)
  for (const message of messages) {
    if (isPlainObject(message)) {
      collectBlockTypes(message.content, types)
    }
  }
  return types
}

/** A provider answer that changes what the profile may do next; null for any other failure. */
export function providerFault(
  status: number,
  body: Buffer | null,
  retryAfter: string | string[] | undefined,
  now: number
): MercuryProviderFault | null {
  return classifyProviderFault(
    status,
    body,
    { 'retry-after': typeof retryAfter === 'string' ? retryAfter : undefined },
    now
  )
}

/**
 * The error the owner sees for an upstream failure: Anthropic's error type when it is a known one,
 * and its message bounded and with anything key-shaped removed. Nothing else from the body, its
 * headers or its request is passed on.
 */
export function sanitizedProviderError(
  status: number,
  body: Buffer | null,
  secrets: readonly string[] = []
): string {
  return formatSanitizedProviderError('messages', status, body, secrets, 'Anthropic')
}

/** Passes the answer through unchanged and notes the usage Anthropic reports in it. */
export function usageMeter(usage: MercuryObservedUsage, stream: boolean): Transform {
  const note = (value: unknown): void => {
    if (!isPlainObject(value)) {
      return
    }
    usage.inputTokens = readPositiveNumber(value, 'input_tokens') ?? usage.inputTokens
    usage.outputTokens = readPositiveNumber(value, 'output_tokens') ?? usage.outputTokens
    usage.cacheReadTokens =
      readPositiveNumber(value, 'cache_read_input_tokens') ?? usage.cacheReadTokens
    usage.cacheWriteTokens =
      readPositiveNumber(value, 'cache_creation_input_tokens') ?? usage.cacheWriteTokens
  }
  return createUsageMeter(stream, (data) => {
    if (!isPlainObject(data)) {
      return
    }
    note(data.usage)
    if (isPlainObject(data.message)) {
      note(data.message.usage)
    }
  })
}
