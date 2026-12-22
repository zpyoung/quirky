'use strict'

// Speaks enough of Pi's RPC protocol to be run as a plugin's agent: it answers `--version`,
// `--list-models` and `--mode rpc`, keeps its session on disk, and logs every launch to the file
// the test names in `globalThis.launchLog`.
// A prompt with "slow" runs until a `finish` file appears in its folder or its process ends; one
// with "background" starts a run of its own.

const fs = require('node:fs')
const path = require('node:path')

const argv = process.argv.slice(2)
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined)
const model = { provider: 'stub', id: 'large', name: 'Large', reasoning: false, input: ['text'] }

function serve() {
  const sessionFile =
    flag('--session') ??
    path.join(process.env.PI_CODING_AGENT_DIR, 'sessions', `${Date.now()}_stub.jsonl`)
  const saved = fs.existsSync(sessionFile)
    ? fs
        .readFileSync(sessionFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : []
  const append = (entry) => fs.appendFileSync(sessionFile, `${JSON.stringify(entry)}\n`)
  const send = (record) => process.stdout.write(`${JSON.stringify(record)}\n`)
  const message = (body) => {
    send({ type: 'message_start', message: body })
    send({ type: 'message_end', message: body })
    if (!fs.existsSync(sessionFile)) {
      fs.mkdirSync(path.dirname(sessionFile), { recursive: true })
      append({ type: 'session', version: 3, id: 'stub', cwd: process.cwd() })
    }
    append({ type: 'message', message: body })
  }
  const say = (text) =>
    message({ role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' })
  let streaming = false
  const begin = () => {
    streaming = true
    send({ type: 'agent_start' })
    send({ type: 'turn_start' })
  }
  const settle = () => {
    streaming = false
    send({ type: 'turn_end', toolResults: [] })
    send({ type: 'agent_end', messages: [], willRetry: false })
    send({ type: 'agent_settled', aborted: false })
  }
  const prompt = (text) => {
    const first = saved.find((entry) => entry.message?.role === 'user')?.message.content[0].text
    begin()
    message({ role: 'user', content: [{ type: 'text', text }] })
    if (text.includes('slow')) {
      send({ type: 'message_start', message: { role: 'assistant', content: [] } })
      const finish = setInterval(() => {
        if (fs.existsSync(path.join(process.env.PI_CODING_AGENT_DIR, 'finish'))) {
          clearInterval(finish)
          say('Finished after all.')
          settle()
        }
      }, 50)
      return
    }
    say(first ? `You first said: ${first}` : `Reply to: ${text}`)
    settle()
    if (text.includes('background')) {
      setTimeout(() => {
        begin()
        message({ role: 'custom', customType: 'job', content: 'job finished', display: true })
        say('The background job finished.')
        settle()
      }, 1_000)
    }
  }
  const handle = (request) => {
    const reply = (data) =>
      send({ id: request.id, type: 'response', command: request.type, success: true, data })
    switch (request.type) {
      case 'prompt':
        reply({ disposition: 'started' })
        prompt(request.message)
        return
      case 'get_state':
        reply({
          model,
          thinkingLevel: 'off',
          sessionFile,
          sessionId: 'stub',
          isStreaming: streaming,
          isCompacting: false,
          pendingMessageCount: 0
        })
        return
      case 'get_available_models':
        reply({ models: [model] })
        return
      case 'get_commands':
        reply({ commands: [] })
        return
      case 'abort':
      case 'set_model':
      case 'set_thinking_level':
        reply(model)
        return
      default:
        send({ id: request.id, type: 'response', command: request.type, success: false })
    }
  }
  let buffered = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    const lines = `${buffered}${String(chunk)}`.split('\n')
    buffered = lines.pop()
    lines.filter(Boolean).forEach((line) => handle(JSON.parse(line)))
  })
  process.stdin.on('end', () => process.exit(0))
}

fs.appendFileSync(globalThis.launchLog, `${JSON.stringify(argv)}\n`)
if (argv.includes('--version')) {
  process.stdout.write('Pi-Bolt 1.5.0, Pi 1.10.0\n')
} else if (argv.includes('--list-models')) {
  process.stdout.write('provider  model  context  max-out  thinking  images\n')
  process.stdout.write('stub  large  200K  32K  no  no\n')
} else {
  serve()
}
