// What a relayed OpenAI Responses call may carry and what its answer means: exact field
// allowlist, safe client function tools only, bounded max_output_tokens, and JSON/SSE usage
// normalization subtracting cached input tokens so cached reads are not double-billed.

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
  'input',
  'instructions',
  'max_output_tokens',
  'stream',
  'tools',
  'tool_choice',
  'parallel_tool_calls',
  'temperature',
  'top_p',
  'reasoning',
  'include',
  'store',
  'text',
  'max_tool_calls',
  'metadata',
  'user',
  'truncation',
  'prompt_cache_key',
  'safety_identifier'
])

const UNBOUNDED_BLOCK_TYPES = new Set([
  'input_file',
  'file',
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

function isResponsesClientTool(tool: unknown): boolean {
  if (!isPlainObject(tool) || tool.type !== 'function') {
    return false
  }
  return typeof tool.name === 'string' && tool.name.length > 0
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

function inspectInput(input: unknown): { types: string[]; hasItemReference: boolean } {
  const types: string[] = []
  let hasItemReference = false
  if (!Array.isArray(input)) {
    return { types, hasItemReference }
  }
  for (const item of input) {
    if (!isPlainObject(item)) {
      continue
    }
    if (item.type === 'item_reference') {
      hasItemReference = true
    }
    collectBlockTypes(item.content, types)
    collectBlockTypes(item.output, types)
  }
  return { types, hasItemReference }
}

/** The Responses request re-serialized with bounded max_output_tokens. */
export function parseResponsesBody(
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
  if (typeof body.input !== 'string' && !Array.isArray(body.input)) {
    return 'input must be a string or a list.'
  }
  if (
    body.instructions !== undefined &&
    body.instructions !== null &&
    typeof body.instructions !== 'string'
  ) {
    return 'instructions must be a string.'
  }
  if (body.stream !== undefined && typeof body.stream !== 'boolean') {
    return 'stream must be true or false.'
  }
  if (body.include !== undefined && body.include !== null) {
    if (!Array.isArray(body.include) || body.include.some((item) => typeof item !== 'string')) {
      return 'include must be a list of strings.'
    }
  }

  let maxTokens: number
  if (body.max_output_tokens !== undefined && body.max_output_tokens !== null) {
    if (!isValidOutputCap(body.max_output_tokens)) {
      return `max_output_tokens must be a whole number up to ${MERCURY_MAX_OUTPUT_TOKENS}.`
    }
    maxTokens = body.max_output_tokens
  } else {
    // subscription endpoints can reject generation parameters absent from the native request
    if (connection?.billing.kind !== 'flat') {
      body.max_output_tokens = MERCURY_MAX_OUTPUT_TOKENS
    }
    maxTokens = MERCURY_MAX_OUTPUT_TOKENS
  }

  if (body.tools !== undefined && body.tools !== null) {
    if (!Array.isArray(body.tools)) {
      return 'tools must be a list.'
    }
    if (body.tools.some((tool) => !isResponsesClientTool(tool))) {
      return 'Mercury may use only client function tools.'
    }
  }
  if (!isSafeToolChoice(body.tool_choice)) {
    return 'Mercury may select only client function tools.'
  }

  const text = JSON.stringify(body)
  const { types, hasItemReference } = inspectInput(body.input)
  const unbounded = hasItemReference || types.some((type) => UNBOUNDED_BLOCK_TYPES.has(type))
  return {
    text,
    stream: body.stream === true,
    maxTokens,
    unsafeTools: false,
    shape: unbounded
      ? null
      : {
          requestBytes: Buffer.byteLength(text),
          maxOutputTokens: maxTokens,
          imageBlocks: types.filter(
            (type) => type === 'input_image' || type === 'image_url' || type === 'image'
          ).length
        }
  }
}

/** Passes the Responses answer through unchanged and normalizes JSON/SSE usage. */
export function responsesUsageMeter(usage: MercuryObservedUsage, stream: boolean): Transform {
  const note = (value: unknown): void => {
    if (!isPlainObject(value)) {
      return
    }
    const inputTokens = readPositiveNumber(value, 'input_tokens')
    const outputTokens = readPositiveNumber(value, 'output_tokens')
    const details = isPlainObject(value.input_tokens_details) ? value.input_tokens_details : null
    const cached = readPositiveNumber(details, 'cached_tokens')
    const cacheWrite = readPositiveNumber(value, 'cache_creation_input_tokens')

    if (inputTokens !== null) {
      // Responses input_tokens includes cached_tokens; subtract so cached reads are not billed twice.
      usage.inputTokens = cached !== null ? Math.max(0, inputTokens - cached) : inputTokens
    }
    if (outputTokens !== null) {
      usage.outputTokens = outputTokens
    }
    if (cached !== null) {
      usage.cacheReadTokens = cached
    }
    if (cacheWrite !== null) {
      usage.cacheWriteTokens = cacheWrite
    }
  }

  return createUsageMeter(stream, (data) => {
    if (!isPlainObject(data)) {
      return
    }
    note(data.usage)
    if (isPlainObject(data.response)) {
      note(data.response.usage)
    }
  })
}
