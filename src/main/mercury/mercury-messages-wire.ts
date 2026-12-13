// What a relayed Messages call may carry and what Anthropic's answer to it means: the exact
// fields a request may send, the provider state an error implies, and the usage a response reports.

import { Transform } from 'node:stream'
import type { MercuryProviderFault } from '../../shared/mercury-profiles'
import { MERCURY_MAX_OUTPUT_TOKENS, type MercuryObservedUsage } from './mercury-spend-gate'
import type { MercuryCallShape } from './mercury-spend-prices'

const MAX_BODY_SCAN_BYTES = 8 * 1024 * 1024
const MAX_SSE_LINE_BYTES = 256 * 1024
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
export type MessagesBody = {
  text: string
  stream: boolean
  maxTokens: number
  shape: MercuryCallShape | null
}

/** The request re-serialized from exactly the fields it may carry, or why it was refused. */
export function parseMessagesBody(raw: Buffer, model: string): MessagesBody | string {
  let value: unknown
  try {
    value = JSON.parse(raw.toString('utf8'))
  } catch {
    return 'The request body is not JSON.'
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 'The request body must be a JSON object.'
  }
  const fields = Object.entries(value)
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
  const unbounded =
    // a server tool bills per use beyond tokens, and a document's pages bill beyond its bytes
    (Array.isArray(body.tools) && body.tools.some((tool) => !isClientTool(tool))) ||
    blocks.some((type) => type === 'document' || type === 'container_upload')
  return {
    text,
    stream: body.stream === true,
    maxTokens,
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
  if (typeof tool !== 'object' || tool === null) {
    return false
  }
  const type: unknown = Reflect.get(tool, 'type')
  return type === undefined || type === 'custom'
}

/** The type of every content block in the system prompt and messages, tool results included. */
function contentBlockTypes(system: unknown, messages: unknown[]): string[] {
  const types: string[] = []
  const visit = (content: unknown, depth: number): void => {
    if (!Array.isArray(content) || depth > 4) {
      return
    }
    for (const block of content) {
      if (typeof block !== 'object' || block === null) {
        continue
      }
      const type: unknown = Reflect.get(block, 'type')
      types.push(typeof type === 'string' ? type : '')
      visit(Reflect.get(block, 'content'), depth + 1)
    }
  }
  visit(system, 0)
  for (const message of messages) {
    if (typeof message === 'object' && message !== null) {
      visit(Reflect.get(message, 'content'), 0)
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
  const error = readErrorBody(body)
  if (status === 401 || error.type === 'authentication_error') {
    return { kind: 'credential-rejected', at: now, retryAt: null }
  }
  if (status === 402 || error.type === 'billing_error' || /credit balance/i.test(error.message)) {
    return { kind: 'credit-exhausted', at: now, retryAt: null }
  }
  if (status === 429 || error.type === 'rate_limit_error') {
    const seconds = typeof retryAfter === 'string' ? Number(retryAfter) : Number.NaN
    return {
      kind: 'rate-limited',
      at: now,
      retryAt: Number.isFinite(seconds) && seconds >= 0 ? now + seconds * 1000 : now + 60_000
    }
  }
  return null
}

const ERROR_TYPES = new Set([
  'invalid_request_error',
  'authentication_error',
  'billing_error',
  'permission_error',
  'not_found_error',
  'request_too_large',
  'rate_limit_error',
  'api_error',
  'overloaded_error'
])
const MAX_ERROR_MESSAGE_CHARS = 500
const KEY_LIKE = /sk-ant-[A-Za-z0-9_-]+/g

/**
 * The error the owner sees for an upstream failure: Anthropic's error type when it is a known one,
 * and its message bounded and with anything key-shaped removed. Nothing else from the body, its
 * headers or its request is passed on.
 */
export function sanitizedProviderError(status: number, body: Buffer | null): string {
  const error = readErrorBody(body)
  const type = ERROR_TYPES.has(error.type)
    ? error.type
    : status >= 500
      ? 'api_error'
      : 'invalid_request_error'
  const message =
    error.message.replace(KEY_LIKE, '[redacted]').slice(0, MAX_ERROR_MESSAGE_CHARS) ||
    `Anthropic answered ${status}.`
  return JSON.stringify({ type: 'error', error: { type, message } })
}

function readErrorBody(body: Buffer | null): { type: string; message: string } {
  try {
    const parsed: unknown = body ? JSON.parse(body.toString('utf8')) : null
    if (typeof parsed === 'object' && parsed !== null && 'error' in parsed) {
      const error = parsed.error
      if (typeof error === 'object' && error !== null) {
        const type = 'type' in error && typeof error.type === 'string' ? error.type : ''
        const message = 'message' in error && typeof error.message === 'string' ? error.message : ''
        return { type, message }
      }
    }
  } catch {
    // an unreadable error body classifies by status alone
  }
  return { type: '', message: '' }
}

/** Passes the answer through unchanged and notes the usage Anthropic reports in it. */
export function usageMeter(usage: MercuryObservedUsage, stream: boolean): Transform {
  let pending = ''
  let whole = ''
  const note = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) {
      return
    }
    const read = (key: string): number | null => {
      const field: unknown = key in value ? Reflect.get(value, key) : undefined
      return typeof field === 'number' ? field : null
    }
    usage.inputTokens = read('input_tokens') ?? usage.inputTokens
    usage.outputTokens = read('output_tokens') ?? usage.outputTokens
    usage.cacheReadTokens = read('cache_read_input_tokens') ?? usage.cacheReadTokens
    usage.cacheWriteTokens = read('cache_creation_input_tokens') ?? usage.cacheWriteTokens
  }
  const event = (line: string): void => {
    if (!line.startsWith('data:')) {
      return
    }
    try {
      const data: unknown = JSON.parse(line.slice(5))
      if (typeof data !== 'object' || data === null) {
        return
      }
      note('usage' in data ? data.usage : undefined)
      const message = 'message' in data ? data.message : undefined
      if (typeof message === 'object' && message !== null && 'usage' in message) {
        note(message.usage)
      }
    } catch {
      // a frame that isn't JSON carries no usage
    }
  }
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      const text = chunk.toString('utf8')
      if (stream) {
        pending += text
        const lines = pending.split('\n')
        pending = lines.pop() ?? ''
        if (pending.length > MAX_SSE_LINE_BYTES) {
          pending = ''
        }
        lines.forEach(event)
      } else if (whole.length < MAX_BODY_SCAN_BYTES) {
        whole += text
      }
      callback(null, chunk)
    },
    flush(callback) {
      if (!stream && whole) {
        try {
          const parsed: unknown = JSON.parse(whole)
          if (typeof parsed === 'object' && parsed !== null && 'usage' in parsed) {
            note(parsed.usage)
          }
        } catch {
          // no usage in an unreadable body
        }
      }
      callback()
    }
  })
}
