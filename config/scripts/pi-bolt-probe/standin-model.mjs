import { createServer } from 'node:http'

const CREDENTIAL_HEADERS = ['authorization', 'x-api-key', 'cookie', 'proxy-authorization']

function sendError(response, { status, errorType = 'invalid_request_error', message = 'refused' }) {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify({ type: 'error', error: { type: errorType, message } }))
}

function replyBlocks({ text, toolCalls = [], blocks = [] }, requestIndex) {
  const textBlocks =
    text === undefined
      ? []
      : [{ start: { type: 'text', text: '' }, deltas: [{ type: 'text_delta', text }] }]
  const toolBlocks = toolCalls.map(({ name, input, id }, callIndex) => ({
    start: {
      type: 'tool_use',
      id: id ?? `toolu_standin_${requestIndex}_${callIndex}`,
      name,
      input: {}
    },
    deltas: [{ type: 'input_json_delta', partial_json: JSON.stringify(input) }]
  }))
  return [...blocks, ...textBlocks, ...toolBlocks]
}

function streamReply(response, reply, { index, body }) {
  const send = (type, data) =>
    response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  const usage = { input_tokens: 1, output_tokens: 1, ...reply.usage }
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  send('message_start', {
    message: {
      id: `msg_standin_${index}`,
      type: 'message',
      role: 'assistant',
      model: body.model,
      content: [],
      stop_reason: null,
      usage
    }
  })
  replyBlocks(reply, index).forEach(({ start, deltas }, blockIndex) => {
    send('content_block_start', { index: blockIndex, content_block: start })
    for (const delta of deltas) {
      send('content_block_delta', { index: blockIndex, delta })
    }
    send('content_block_stop', { index: blockIndex })
  })
  if (reply.stalls) {
    return
  }
  const stopReason = reply.stopReason ?? (reply.toolCalls?.length ? 'tool_use' : 'end_turn')
  send('message_delta', { delta: { stop_reason: stopReason }, usage })
  send('message_stop', {})
  response.end()
}

async function readBody(incoming) {
  const chunks = []
  for await (const chunk of incoming) {
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * Starts a local Anthropic Messages server on 127.0.0.1 whose replies come from `script`.
 *
 * `script(request)` may be async and receives `{ index, path, headers, body }`, where `index`
 * counts model requests from 0 and `body` is the parsed request. It returns either
 * `{ blocks?: [{ start, deltas }], text?, toolCalls?: [{ name, input, id? }], stopReason?, usage?, stalls? }`,
 * streamed as one assistant message in that order, which never ends when it `stalls`, or `{ status, errorType?, message? }` to fail the request with that HTTP status.
 *
 * Resolves to `{ url, requests, errors, stop() }`. `requests` holds every model request in arrival
 * order, without credential headers. `errors` holds whatever `script` threw.
 *
 * `anyFormat` takes requests in every provider's format; `script` can only fail those.
 */
export async function startStandin(script, { anyFormat = false } = {}) {
  const requests = []
  const errors = []

  async function answer(incoming, response) {
    const rawBody = await readBody(incoming)
    const { pathname } = new URL(incoming.url, 'http://127.0.0.1')
    if (incoming.method !== 'POST' || !(anyFormat || pathname.endsWith('/v1/messages'))) {
      sendError(response, { status: 404, errorType: 'not_found_error', message: 'not found' })
      return
    }
    const headers = { ...incoming.headers }
    for (const name of CREDENTIAL_HEADERS) {
      delete headers[name]
    }
    const body = JSON.parse(rawBody)
    const request = { index: requests.length, path: incoming.url, headers, body }
    requests.push(request)
    const reply = await script(request)
    if (reply.status) {
      sendError(response, reply)
    } else {
      streamReply(response, reply, request)
    }
  }

  const server = createServer((incoming, response) => {
    answer(incoming, response).catch((error) => {
      errors.push(error)
      if (!response.headersSent) {
        // 400 so the client does not retry a broken script
        sendError(response, { status: 400, message: 'the stand-in script failed' })
      } else {
        response.destroy()
      }
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  let stopping
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    errors,
    stop() {
      stopping ??= new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
      return stopping
    }
  }
}
