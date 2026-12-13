// A deterministic OpenAI-compatible model on loopback for real Mercury owners in tests. A marker
// `[[mq:name]]` in the latest user message picks the scripted reply, so no outcome depends on a
// model, and every request is counted so a repeated side effect shows up at the model itself.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

export type FakeModelRequest = {
  scenario: string | null
  afterTool: boolean
  toolResult: string
  /** The newest user message as the owner sent it, which is where it appends recalled notes. */
  userText: string
  /** The names of the tools the owner offered on this request. */
  tools: string[]
}

type Message = { role?: unknown; content?: unknown }

export class FakeMercuryModel {
  readonly requests: FakeModelRequest[] = []
  private readonly hung: ServerResponse[] = []
  private readonly holds = new Map<
    string,
    { held: { entry: FakeModelRequest; response: ServerResponse } | null }
  >()
  private readonly scripted = new Map<string, { name: string; args: unknown }>()
  private server: Server | null = null
  baseUrl = ''

  async listen(): Promise<this> {
    const server = createServer((request, response) => this.handle(request, response))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    this.baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/v1`
    this.server = server
    return this
  }

  /** Ends every reply the `slow` scenario left open, and every held one. */
  releaseHung(): void {
    for (const response of this.hung.splice(0)) {
      response.destroy()
    }
    for (const hold of this.holds.values()) {
      hold.held?.response.destroy()
    }
    this.holds.clear()
  }

  /**
   * Keeps the next request of `scenario` waiting, so whatever made it is still running, until
   * `release` answers it as scripted. Its request counts the moment it arrives.
   */
  hold(scenario: string): { arrived(): boolean; release(): void } {
    const hold: { held: { entry: FakeModelRequest; response: ServerResponse } | null } = {
      held: null
    }
    this.holds.set(scenario, hold)
    return {
      arrived: () => hold.held !== null,
      release: () => {
        if (this.holds.get(scenario) === hold) {
          this.holds.delete(scenario)
        }
        if (hold.held !== null && !hold.held.response.destroyed) {
          this.reply(hold.held.entry, hold.held.response)
        }
      }
    }
  }

  async close(): Promise<void> {
    this.releaseHung()
    await new Promise<void>((resolve) =>
      this.server ? this.server.close(() => resolve()) : resolve()
    )
  }

  /** Makes `scenario` call the tool `name` with `args` once, then answer `TOOL_RESULT <result>`. */
  scriptToolCall(scenario: string, name: string, args: unknown): void {
    this.scripted.set(scenario, { name, args })
  }

  forScenario(name: string): FakeModelRequest[] {
    return this.requests.filter((request) => request.scenario === name)
  }

  private handle(request: IncomingMessage, response: ServerResponse): void {
    let body = ''
    request.on('data', (chunk) => (body += String(chunk)))
    request.on('end', () => {
      if (request.method === 'GET' && request.url?.endsWith('/models')) {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(
          JSON.stringify({ object: 'list', data: [{ id: 'mq-fixture', object: 'model' }] })
        )
        return
      }
      if (request.method !== 'POST' || !request.url?.endsWith('/chat/completions')) {
        response.writeHead(404)
        response.end()
        return
      }
      const messages = readMessages(body)
      const last = messages.at(-1)
      const user = messages.findLast((message) => message.role === 'user')
      const scenario = /\[\[mq:([a-z-]+)\]\]/.exec(contentText(user?.content))?.[1] ?? null
      const entry: FakeModelRequest = {
        scenario,
        afterTool: last?.role === 'tool',
        toolResult: last?.role === 'tool' ? contentText(last.content) : '',
        userText: contentText(user?.content),
        tools: readToolNames(body)
      }
      this.requests.push(entry)
      const hold = scenario === null ? undefined : this.holds.get(scenario)
      if (hold !== undefined && hold.held === null) {
        hold.held = { entry, response }
        return
      }
      this.reply(entry, response)
    })
  }

  private reply(entry: FakeModelRequest, response: ServerResponse): void {
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    const send = (chunks: unknown[]): void => {
      for (const chunk of chunks) {
        response.write(`data: ${JSON.stringify(chunk)}\n\n`)
      }
      response.write('data: [DONE]\n\n')
      response.end()
    }
    switch (entry.scenario) {
      case 'hello':
        send(textChunks('Hello from the fixture.'))
        return
      case 'terminal':
        if (entry.afterTool) {
          send(
            textChunks(
              /denied|not allowed|unavailable/i.test(entry.toolResult) ? 'TOOL_DENIED' : 'TOOL_RAN'
            )
          )
          return
        }
        send([toolChunk('call_terminal', 'terminal', { command: 'printf ran >> side-effect.txt' })])
        return
      case 'slow':
        response.write(`data: ${JSON.stringify(textChunks('Waiting')[0])}\n\n`)
        this.hung.push(response)
        return
      default: {
        const scripted = entry.scenario === null ? undefined : this.scripted.get(entry.scenario)
        if (scripted === undefined) {
          send(textChunks('UNSCRIPTED'))
        } else if (entry.afterTool) {
          send(textChunks(`TOOL_RESULT ${entry.toolResult}`))
        } else {
          send([toolChunk(`call_${entry.scenario ?? 'tool'}`, scripted.name, scripted.args)])
        }
      }
    }
  }
}

function readToolNames(body: string): string[] {
  try {
    const parsed: unknown = JSON.parse(body)
    const tools =
      typeof parsed === 'object' && parsed !== null && 'tools' in parsed ? parsed.tools : null
    return Array.isArray(tools)
      ? tools.flatMap((tool: unknown) => {
          const fn =
            typeof tool === 'object' && tool !== null && 'function' in tool ? tool.function : null
          const name = typeof fn === 'object' && fn !== null && 'name' in fn ? fn.name : null
          return typeof name === 'string' ? [name] : []
        })
      : []
  } catch {
    return []
  }
}

function readMessages(body: string): Message[] {
  try {
    const parsed: unknown = JSON.parse(body)
    const messages =
      typeof parsed === 'object' && parsed !== null && 'messages' in parsed ? parsed.messages : null
    return Array.isArray(messages) ? messages : []
  } catch {
    return []
  }
}

function contentText(content: unknown): string {
  if (typeof content === 'string') {
    return content
  }
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        typeof part === 'object' && part !== null && 'text' in part ? String(part.text) : ''
      )
      .join('')
  }
  return ''
}

function textChunks(text: string): unknown[] {
  const middle = Math.max(1, Math.floor(text.length / 2))
  return [
    { choices: [{ index: 0, delta: { content: text.slice(0, middle) }, finish_reason: null }] },
    { choices: [{ index: 0, delta: { content: text.slice(middle) }, finish_reason: 'stop' }] }
  ]
}

function toolChunk(id: string, name: string, args: unknown): unknown {
  return {
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            { index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
          ]
        },
        finish_reason: 'tool_calls'
      }
    ]
  }
}
