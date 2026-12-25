import { createServer } from 'node:http'

const USAGE = { input: 1_000, output: 200 }

const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify({ type: name, ...data })}\n\n`
const chunk = (data) => `data: ${JSON.stringify({ object: 'chat.completion.chunk', ...data })}\n\n`

function messagesAnswer({ model, text = '', tool, usage }) {
  const block = tool
    ? { type: 'tool_use', id: 'toolu_1', name: tool.name, input: {} }
    : { type: 'text', text: '' }
  const delta = tool
    ? { type: 'input_json_delta', partial_json: JSON.stringify(tool.input) }
    : { type: 'text_delta', text }
  const message = {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model,
    content: [],
    stop_reason: null,
    usage: { input_tokens: usage.input, output_tokens: 1 }
  }
  return [
    event('message_start', { message }),
    event('content_block_start', { index: 0, content_block: block }),
    event('content_block_delta', { index: 0, delta }),
    event('content_block_stop', { index: 0 }),
    event('message_delta', {
      delta: { stop_reason: tool ? 'tool_use' : 'end_turn' },
      usage: { output_tokens: usage.output }
    }),
    event('message_stop', {})
  ]
}

function chatAnswer({ model, text = '', tool, usage }) {
  const call = tool && {
    index: 0,
    id: 'call_1',
    type: 'function',
    function: { name: tool.name, arguments: JSON.stringify(tool.input) }
  }
  const base = { id: 'chat_1', model }
  return [
    chunk({
      ...base,
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', ...(call ? { tool_calls: [call] } : { content: text }) }
        }
      ]
    }),
    chunk({
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }]
    }),
    chunk({
      ...base,
      choices: [],
      usage: {
        prompt_tokens: usage.input,
        completion_tokens: usage.output,
        total_tokens: usage.input + usage.output
      }
    }),
    'data: [DONE]\n\n'
  ]
}

const textOf = (content) =>
  typeof content === 'string' ? content : (content ?? []).map(({ text }) => text ?? '').join('')

/**
 * A provider on loopback that calls no model. `answer` is given each request it receives and says
 * what comes back: `{ text }`, `{ tool }`, `{ status, message }`, `{ cut: true }` or `{ hang: true }`. The last two
 * can have a text with it, which arrives before the connection breaks or goes silent. Every request is kept, so a
 * case can prove what reached a provider and what did not.
 */
export async function openStandInProvider(answer) {
  const requests = []
  const provider = { answer, requests, url: '', close: null }
  const server = createServer((incoming, response) => {
    let text = ''
    incoming.on('data', (part) => {
      text += part
    })
    incoming.on('end', () => {
      const body = JSON.parse(text)
      const isChat = incoming.url.endsWith('/chat/completions')
      const request = {
        path: incoming.url,
        headers: incoming.headers,
        body,
        prompt: textOf(body.messages.findLast(({ role }) => role === 'user')?.content),
        hasToolResult: /"tool_result"|"role":"tool"/.test(text)
      }
      requests.push(request)
      const reply = provider.answer(request, requests.length)
      if (reply.hang && !reply.text) {
        return
      }
      if (reply.status) {
        const error = { type: reply.type ?? 'invalid_request_error', message: reply.message }
        response.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers })
        response.end(JSON.stringify({ type: 'error', error }))
        return
      }
      const write = isChat ? chatAnswer : messagesAnswer
      const parts = write({ usage: USAGE, model: body.model, ...reply })
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      if (reply.cut || reply.hang) {
        const sent = reply.text
          ? parts.slice(0, parts.findIndex((part) => part.includes(reply.text)) + 1)
          : [parts[0]]
        response.write(sent.join(''), () => reply.cut && response.destroy())
        return
      }
      response.end(parts.join(''))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  provider.url = `http://127.0.0.1:${server.address().port}`
  provider.close = () =>
    new Promise((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    })
  return provider
}
