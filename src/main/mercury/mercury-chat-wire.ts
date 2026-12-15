// What a relayed OpenAI Chat Completions call may carry and what its answer means: exact field
// allowlist, safe client function tools only, bounded output tokens, forced streaming usage, and
// usage normalization subtracting cached prompt tokens so cached reads are not double-billed.

import type { Transform } from 'node:stream'
import type { MercuryConnection } from '../../shared/mercury-connections'
import { MERCURY_MAX_OUTPUT_TOKENS, type MercuryObservedUsage } from './mercury-spend-gate'
import {
  collectBlockTypes,
  createUsageMeter,
  isPlainObject,
  parseJsonObject,
  readPositiveNumber,
  type ParsedWireBody
} from './mercury-provider-wire'

const ALLOWED_FIELDS = new Set([
  'model',
  'messages',
  'max_tokens',
  'max_completion_tokens',
  'stream',
  'stream_options',
  'tools',
  'tool_choice',
  'parallel_tool_calls',
  'temperature',
  'top_p',
  'stop',
  'seed',
  'presence_penalty',
  'frequency_penalty',
  'logit_bias',
  'logprobs',
  'top_logprobs',
  'response_format',
  'reasoning_effort',
  'reasoning',
  'service_tier',
  'store',
  'user',
  'metadata',
  'n'
])

const UNBOUNDED_BLOCK_TYPES = new Set([
  'file',
  'input_file',
  'document',
  'container_upload',
  'input_audio',
  'audio'
])

function isValidOutputCap(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MERCURY_MAX_OUTPUT_TOKENS
  )
}

function isChatClientTool(tool: unknown): boolean {
  if (!isPlainObject(tool) || tool.type !== 'function') {
    return false
  }
  return (
    isPlainObject(tool.function) &&
    typeof tool.function.name === 'string' &&
    tool.function.name.length > 0
  )
}

function isSafeToolChoice(choice: unknown): boolean {
  if (choice === undefined || choice === null) {
    return true
  }
  if (typeof choice === 'string') {
    return choice === 'none' || choice === 'auto' || choice === 'required'
  }
  return isPlainObject(choice) && choice.type === 'function'
}

function messageBlockTypes(messages: unknown[]): { types: string[]; hasAudio: boolean } {
  const types: string[] = []
  let hasAudio = false
  for (const message of messages) {
    if (!isPlainObject(message)) {
      continue
    }
    if (message.audio !== undefined && message.audio !== null) {
      hasAudio = true
    }
    collectBlockTypes(message.content, types)
  }
  return { types, hasAudio }
}

/** The Chat Completions request re-serialized with bounded output and streaming usage enabled. */
export function parseChatBody(
  raw: Buffer,
  model: string,
  connection?: MercuryConnection
): ParsedWireBody | string {
  const parsed = parseJsonObject(raw)
  if ('error' in parsed) {
    return parsed.error
  }
  const fields = Object.entries(parsed.value)
  const unknown = fields.find(([key]) => !ALLOWED_FIELDS.has(key))
  if (unknown) {
    return `Mercury may not send the ${unknown[0]} field.`
  }
  const body: Record<string, unknown> = Object.fromEntries(fields)
  if (body.model !== model) {
    return 'This profile may call only the model you chose for it.'
  }
  if (!Array.isArray(body.messages)) {
    return 'messages must be a list.'
  }
  if (body.stream !== undefined && typeof body.stream !== 'boolean') {
    return 'stream must be true or false.'
  }
  if (body.n !== undefined && body.n !== null && body.n !== 1) {
    return 'n must be 1.'
  }

  const rawMaxTokens = body.max_tokens
  const rawMaxCompletion = body.max_completion_tokens
  if (rawMaxTokens !== undefined && rawMaxTokens !== null && !isValidOutputCap(rawMaxTokens)) {
    return `max_tokens must be a whole number up to ${MERCURY_MAX_OUTPUT_TOKENS}.`
  }
  if (
    rawMaxCompletion !== undefined &&
    rawMaxCompletion !== null &&
    !isValidOutputCap(rawMaxCompletion)
  ) {
    return `max_completion_tokens must be a whole number up to ${MERCURY_MAX_OUTPUT_TOKENS}.`
  }
  let maxTokens: number
  if (
    (rawMaxTokens === undefined || rawMaxTokens === null) &&
    (rawMaxCompletion === undefined || rawMaxCompletion === null)
  ) {
    if (rawMaxTokens === null) {
      delete body.max_tokens
    }
    if (connection?.billing.kind !== 'flat') {
      if (connection && connection.provider !== 'openai') {
        body.max_tokens = MERCURY_MAX_OUTPUT_TOKENS
      } else {
        body.max_completion_tokens = MERCURY_MAX_OUTPUT_TOKENS
      }
    }
    maxTokens = MERCURY_MAX_OUTPUT_TOKENS
  } else {
    maxTokens = Math.max(
      typeof rawMaxTokens === 'number' ? rawMaxTokens : 0,
      typeof rawMaxCompletion === 'number' ? rawMaxCompletion : 0
    )
  }

  const stream = body.stream === true
  if (stream) {
    const options = body.stream_options
    if (options === undefined || options === null) {
      if (!connection || connection.provider === 'openai' || connection.provider === 'openrouter') {
        body.stream_options = { include_usage: true }
      }
    } else {
      if (!isPlainObject(options)) {
        return 'stream_options must be an object.'
      }
      if (options.include_usage === false) {
        return 'stream_options.include_usage must be true when streaming.'
      }
      body.stream_options = { ...options, include_usage: true }
    }
  } else if (body.stream_options !== undefined && body.stream_options !== null) {
    return 'stream_options is only allowed when stream is true.'
  }

  if (body.tools !== undefined && body.tools !== null) {
    if (!Array.isArray(body.tools)) {
      return 'tools must be a list.'
    }
    if (body.tools.some((tool) => !isChatClientTool(tool))) {
      return 'Mercury may use only client function tools.'
    }
  }
  if (!isSafeToolChoice(body.tool_choice)) {
    return 'Mercury may select only client function tools.'
  }

  const text = JSON.stringify(body)
  const { types, hasAudio } = messageBlockTypes(body.messages)
  const unbounded = hasAudio || types.some((type) => UNBOUNDED_BLOCK_TYPES.has(type))
  return {
    text,
    stream,
    maxTokens,
    unsafeTools: false,
    shape: unbounded
      ? null
      : {
          requestBytes: Buffer.byteLength(text),
          maxOutputTokens: maxTokens,
          imageBlocks: types.filter((type) => type === 'image_url' || type === 'image').length
        }
  }
}

/** Passes the Chat Completions answer through unchanged and normalizes JSON/SSE usage. */
export function chatUsageMeter(usage: MercuryObservedUsage, stream: boolean): Transform {
  const note = (value: unknown): void => {
    if (!isPlainObject(value)) {
      return
    }
    const promptTokens = readPositiveNumber(value, 'prompt_tokens')
    const inputTokens = readPositiveNumber(value, 'input_tokens')
    const completionTokens =
      readPositiveNumber(value, 'completion_tokens') ?? readPositiveNumber(value, 'output_tokens')
    const details = isPlainObject(value.prompt_tokens_details)
      ? value.prompt_tokens_details
      : isPlainObject(value.input_tokens_details)
        ? value.input_tokens_details
        : null
    const detailsCached = readPositiveNumber(details, 'cached_tokens')
    const directCached =
      readPositiveNumber(value, 'prompt_cache_hit_tokens') ??
      readPositiveNumber(value, 'cache_read_input_tokens')
    const cached = detailsCached ?? directCached
    const cacheWrite =
      readPositiveNumber(details, 'cache_write_tokens') ??
      readPositiveNumber(value, 'cache_creation_input_tokens')

    if (promptTokens !== null) {
      // OpenAI prompt_tokens includes cached_tokens; subtract so cached reads are not billed twice.
      const includedCached = (cached ?? 0) + (detailsCached !== null ? (cacheWrite ?? 0) : 0)
      usage.inputTokens = Math.max(0, promptTokens - includedCached)
    } else if (inputTokens !== null) {
      usage.inputTokens =
        detailsCached !== null ? Math.max(0, inputTokens - detailsCached) : inputTokens
    }
    if (completionTokens !== null) {
      usage.outputTokens = completionTokens
    }
    if (cached !== null) {
      usage.cacheReadTokens = cached
    }
    if (cacheWrite !== null) {
      usage.cacheWriteTokens = cacheWrite
    }
  }

  return createUsageMeter(stream, (data) => {
    if (isPlainObject(data)) {
      note(data.usage)
    }
  })
}
