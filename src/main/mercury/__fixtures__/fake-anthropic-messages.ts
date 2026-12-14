// A deterministic Anthropic Messages endpoint on loopback, standing in for api.anthropic.com
// behind the Mercury relay. The API key picks the answer, so a test names a profile's provider
// state by the key it stores, and every request is kept so a leaked fact or key shows up here.
// A request whose text says FAKE_ANTHROPIC_FLAKY is overloaded once, so its retry is answered.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

export const FAKE_ANTHROPIC_KEYS = {
  rejected: 'sk-ant-api03-fixture-rejected-000000',
  rateLimited: 'sk-ant-api03-fixture-ratelimit-00000',
  noCredit: 'sk-ant-api03-fixture-nocredit-000000'
} as const

export const FAKE_ANTHROPIC_FLAKY = '[flaky]'

export type FakeAnthropicRequest = {
  apiKey: string
  model: string | null
  stream: boolean
  /** Every text the request carried, system and history included. */
  text: string
}

export class FakeAnthropicMessages {
  readonly requests: FakeAnthropicRequest[] = []
  private readonly overloaded = new Set<string>()
  private server: Server | null = null
  url = new URL('http://127.0.0.1/v1/messages')

  async listen(): Promise<this> {
    const server = createServer((request, response) => this.handle(request, response))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    this.url = new URL(`http://127.0.0.1:${port}/v1/messages`)
    this.server = server
    return this
  }

  async close(): Promise<void> {
    const server = this.server
    server?.closeAllConnections()
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  }

  forKey(apiKey: string): FakeAnthropicRequest[] {
    return this.requests.filter((request) => request.apiKey === apiKey)
  }

  private handle(request: IncomingMessage, response: ServerResponse): void {
    let body = ''
    request.on('data', (chunk) => (body += String(chunk)))
    request.on('end', () => {
      const apiKey = String(request.headers['x-api-key'] ?? '')
      const parsed = parse(body)
      this.requests.push({
        apiKey,
        model: typeof parsed.model === 'string' ? parsed.model : null,
        stream: parsed.stream === true,
        text: body
      })
      if (apiKey === FAKE_ANTHROPIC_KEYS.rejected) {
        return error(response, 401, 'authentication_error', 'invalid x-api-key')
      }
      if (apiKey === FAKE_ANTHROPIC_KEYS.rateLimited) {
        return error(response, 429, 'rate_limit_error', 'Number of requests exceeded', {
          'retry-after': '120'
        })
      }
      if (apiKey === FAKE_ANTHROPIC_KEYS.noCredit) {
        return error(
          response,
          400,
          'invalid_request_error',
          'Your credit balance is too low to access the Anthropic API.'
        )
      }
      if (body.includes(FAKE_ANTHROPIC_FLAKY) && !this.overloaded.has(body)) {
        this.overloaded.add(body)
        return error(response, 503, 'overloaded_error', 'Overloaded')
      }
      const reply = `Noted (${this.requests.length}).`
      if (parsed.stream !== true) {
        response.writeHead(200, { 'content-type': 'application/json', 'request-id': 'req_fixture' })
        response.end(
          JSON.stringify({
            id: 'msg_fixture',
            type: 'message',
            role: 'assistant',
            model: parsed.model,
            content: [{ type: 'text', text: reply }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 10, output_tokens: 4 }
          })
        )
        return
      }
      response.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': 'req_fixture' })
      const events: [string, unknown][] = [
        [
          'message_start',
          {
            type: 'message_start',
            message: {
              id: 'msg_fixture',
              type: 'message',
              role: 'assistant',
              model: parsed.model,
              content: [],
              stop_reason: null,
              usage: { input_tokens: 10, output_tokens: 1 }
            }
          }
        ],
        [
          'content_block_start',
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }
        ],
        [
          'content_block_delta',
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: reply } }
        ],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        [
          'message_delta',
          {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn', stop_sequence: null },
            usage: { output_tokens: 4 }
          }
        ],
        ['message_stop', { type: 'message_stop' }]
      ]
      for (const [name, data] of events) {
        response.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
      }
      response.end()
    })
  }
}

function parse(body: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(body)
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value))
      : {}
  } catch {
    return {}
  }
}

function error(
  response: ServerResponse,
  status: number,
  type: string,
  message: string,
  headers: Record<string, string> = {}
): void {
  response.writeHead(status, { 'content-type': 'application/json', ...headers })
  response.end(JSON.stringify({ type: 'error', error: { type, message } }))
}
