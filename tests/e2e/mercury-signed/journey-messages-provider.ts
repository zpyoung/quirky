// The journey's deterministic Anthropic Messages provider on loopback, which the app's relay reaches
// only in a QUIRKY_MERCURY_JOURNEY_PROVIDER=main build. A `%%journey:<scenario>%%` marker in the
// newest typed message, or failing that in the system prompt a bot's instructions go into, picks the
// script for that turn, so no outcome depends on a model and no call is ever billed. Every request is kept, so recall, a repeated side effect or a leaked key shows up
// here. It answers only the fixture key; anything else is a 401 and recorded as a problem.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { MERCURY_JOURNEY_FIXTURE_KEY } from '../../../src/main/mercury/mercury-journey-provider'

export type JourneyRequest = {
  apiKey: string
  model: string | null
  stream: boolean
  /** The scenario the newest typed message names, else the one the system prompt names, or null. */
  scenario: string | null
  /** The newest typed user message: what you sent, or the wake Quirky sent a bot. */
  typed: string
  /** The tool names the owner offered on this request. */
  tools: string[]
  /** Each tool result since the newest typed message, oldest first. */
  toolResults: string[]
  /** The whole request body, system prompt and history included. */
  body: string
  at: number
}

export type JourneyReply = { tool: string; input: unknown } | { text: string }

/** Answers one request of a scripted turn from what this turn's tools have returned so far. */
export type JourneyScript = (turn: {
  typed: string
  toolResults: string[]
  tools: string[]
}) => JourneyReply

// percent signs, because the chat composer auto-closes brackets and opens a mention list on @
const MARKER = /%%journey:([a-z0-9-]+)%%/g

/** The marker that picks `scenario`'s script when typed into a chat. */
export function journeyMarker(scenario: string): string {
  return `%%journey:${scenario}%%`
}

type Block = { type?: unknown; text?: unknown; content?: unknown }
type Message = { role?: unknown; content?: unknown }

export class JourneyMessagesProvider {
  readonly requests: JourneyRequest[] = []
  /** Anything the provider refused or could not script; a passing journey leaves this empty. */
  readonly problems: string[] = []
  private readonly scripts = new Map<string, JourneyScript>()
  private server: Server | null = null
  port = 0

  async listen(): Promise<this> {
    const server = createServer((request, response) => this.handle(request, response))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    this.port = typeof address === 'object' && address !== null ? address.port : 0
    this.server = server
    return this
  }

  async close(): Promise<void> {
    const server = this.server
    server?.closeAllConnections()
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  }

  script(scenario: string, script: JourneyScript): void {
    this.scripts.set(scenario, script)
  }

  /** One tool call, then a closing line that quotes what the tool returned. */
  scriptToolCall(scenario: string, tool: string, input: unknown): void {
    this.script(scenario, ({ toolResults }) =>
      toolResults.length === 0
        ? { tool, input }
        : { text: `TOOL_RESULT ${toolResults.at(-1) ?? ''}` }
    )
  }

  forScenario(scenario: string): JourneyRequest[] {
    return this.requests.filter((request) => request.scenario === scenario)
  }

  /** Requests whose body carries `text` anywhere, a bot's own instructions included. */
  carrying(text: string): JourneyRequest[] {
    return this.requests.filter((request) => request.body.includes(text))
  }

  private handle(request: IncomingMessage, response: ServerResponse): void {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => (body += chunk))
    request.on('end', () => {
      if (request.method !== 'POST' || request.url !== '/v1/messages') {
        this.problems.push(`unexpected ${request.method ?? '?'} ${request.url ?? '?'}`)
        return error(response, 404, 'not_found_error', 'Only POST /v1/messages is served.')
      }
      const apiKey = String(request.headers['x-api-key'] ?? '')
      const parsed = parseObject(body)
      const messages: Message[] = Array.isArray(parsed.messages) ? parsed.messages : []
      const turn = currentTurn(messages)
      const entry: JourneyRequest = {
        apiKey,
        model: typeof parsed.model === 'string' ? parsed.model : null,
        stream: parsed.stream === true,
        scenario: lastMarker(turn.typed) ?? lastMarker(blockText(parsed.system)),
        typed: turn.typed,
        tools: toolNames(parsed.tools),
        toolResults: turn.toolResults,
        body,
        at: Date.now()
      }
      this.requests.push(entry)
      if (apiKey !== MERCURY_JOURNEY_FIXTURE_KEY) {
        this.problems.push('a request carried a key that is not the journey fixture')
        return error(response, 401, 'authentication_error', 'invalid x-api-key')
      }
      this.reply(entry, response)
    })
  }

  private reply(entry: JourneyRequest, response: ServerResponse): void {
    const script = entry.scenario === null ? undefined : this.scripts.get(entry.scenario)
    let reply: JourneyReply = { text: `Noted (${this.requests.length}).` }
    if (script !== undefined) {
      reply = script({ typed: entry.typed, toolResults: entry.toolResults, tools: entry.tools })
    }
    if ('tool' in reply) {
      const offered = resolveTool(entry.tools, reply.tool)
      if (offered === null) {
        this.problems.push(
          `${entry.scenario ?? 'an unscripted turn'} wanted ${reply.tool}, not offered`
        )
        reply = { text: `JOURNEY_TOOL_NOT_OFFERED ${reply.tool}` }
      } else {
        reply = { tool: offered, input: reply.input }
      }
    }
    const id = `msg_journey_${this.requests.length}`
    const block =
      'tool' in reply
        ? { type: 'tool_use', id: `toolu_journey_${this.requests.length}`, name: reply.tool }
        : { type: 'text', text: '' }
    const stopReason = 'tool' in reply ? 'tool_use' : 'end_turn'
    if (!entry.stream) {
      response.writeHead(200, { 'content-type': 'application/json', 'request-id': id })
      response.end(
        JSON.stringify({
          id,
          type: 'message',
          role: 'assistant',
          model: entry.model,
          content: [
            'tool' in reply ? { ...block, input: reply.input } : { type: 'text', text: reply.text }
          ],
          stop_reason: stopReason,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 4 }
        })
      )
      return
    }
    const delta =
      'tool' in reply
        ? { type: 'input_json_delta', partial_json: JSON.stringify(reply.input) }
        : { type: 'text_delta', text: reply.text }
    const events: [string, unknown][] = [
      [
        'message_start',
        {
          type: 'message_start',
          message: {
            id,
            type: 'message',
            role: 'assistant',
            model: entry.model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 1 }
          }
        }
      ],
      [
        'content_block_start',
        {
          type: 'content_block_start',
          index: 0,
          content_block: 'tool' in reply ? { ...block, input: {} } : block
        }
      ],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      [
        'message_delta',
        {
          type: 'message_delta',
          delta: { stop_reason: stopReason, stop_sequence: null },
          usage: { output_tokens: 4 }
        }
      ],
      ['message_stop', { type: 'message_stop' }]
    ]
    response.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': id })
    for (const [name, data] of events) {
      response.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
    }
    response.end()
  }
}

/** The offered tool named `wanted`, or the one a namespace prefixes with `__`. */
function resolveTool(offered: readonly string[], wanted: string): string | null {
  return (
    offered.find((name) => name === wanted) ??
    offered.find((name) => name.endsWith(`__${wanted}`)) ??
    null
  )
}

/** The newest typed user message and every tool result answered after it. */
function currentTurn(messages: readonly Message[]): { typed: string; toolResults: string[] } {
  let typed = ''
  const toolResults: string[] = []
  for (const message of messages) {
    if (message.role !== 'user') {
      continue
    }
    const blocks: Block[] =
      typeof message.content === 'string'
        ? [{ type: 'text', text: message.content }]
        : Array.isArray(message.content)
          ? message.content
          : []
    const results = blocks.filter((block) => block.type === 'tool_result')
    if (results.length === 0) {
      typed = blocks.map((block) => (typeof block.text === 'string' ? block.text : '')).join('')
      toolResults.length = 0
      continue
    }
    for (const result of results) {
      toolResults.push(blockText(result.content))
    }
  }
  return { typed, toolResults }
}

function blockText(content: unknown): string {
  if (typeof content === 'string') {
    return content
  }
  if (Array.isArray(content)) {
    return content.map((part: Block) => (typeof part.text === 'string' ? part.text : '')).join('')
  }
  return ''
}

function lastMarker(text: string): string | null {
  let scenario: string | null = null
  for (const match of text.matchAll(MARKER)) {
    scenario = match[1] ?? null
  }
  return scenario
}

function toolNames(tools: unknown): string[] {
  if (!Array.isArray(tools)) {
    return []
  }
  return tools.flatMap((tool: unknown) => {
    const name = typeof tool === 'object' && tool !== null ? Reflect.get(tool, 'name') : null
    return typeof name === 'string' ? [name] : []
  })
}

function parseObject(
  body: string
): Record<string, unknown> & { messages?: unknown; tools?: unknown; system?: unknown } {
  try {
    const value: unknown = JSON.parse(body)
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value))
      : {}
  } catch {
    return {}
  }
}

function error(response: ServerResponse, status: number, type: string, message: string): void {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ type: 'error', error: { type, message } }))
}

/**
 * The first object anywhere in a tool result that has every one of `keys`, looking through JSON
 * text nested in strings, since an MCP result arrives as text that may itself wrap JSON.
 */
export function findInToolResult(
  text: string,
  keys: readonly string[]
): Record<string, unknown> | null {
  const visit = (value: unknown, depth: number): Record<string, unknown> | null => {
    if (depth > 6) {
      return null
    }
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          return visit(JSON.parse(trimmed), depth + 1)
        } catch {
          return null
        }
      }
      return null
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = visit(item, depth + 1)
        if (found !== null) {
          return found
        }
      }
      return null
    }
    if (typeof value === 'object' && value !== null) {
      const record = Object.fromEntries(Object.entries(value))
      if (keys.every((key) => key in record)) {
        return record
      }
      for (const item of Object.values(record)) {
        const found = visit(item, depth + 1)
        if (found !== null) {
          return found
        }
      }
    }
    return null
  }
  return visit(text, 0)
}
