'use strict'

// Stands in for the `pi-bolt` program in end-to-end tests: Pi's RPC protocol over stdio, with
// scripted replies. It opens no connection and keeps everything under PI_CODING_AGENT_DIR.
//
// A prompt picks its script by a word in it: "slow" streams until stopped, "ask" opens a dialog,
// "background" starts a run of its own afterwards, "crash" exits mid-reply. Like a Pi extension, it
// also reports statuses: a todo count, and during a slow run a long colored one.

const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const VERSION = process.env.PI_BOLT_STAND_IN_VERSION || '1.5.0'
const MODELS = [
  { id: 'large', name: 'Stub Large', reasoning: true, contextWindow: 200_000, maxTokens: 32_000 },
  { id: 'small', name: 'Stub Small', reasoning: false, contextWindow: 128_000, maxTokens: 16_000 }
].map((model) => ({ ...model, provider: 'stub', api: 'openai-completions', input: ['text'] }))
// Each cap stays under the host deadline for that call, so a forgotten gate answers late, not never.
const GATE_CAP_MS = { 'stand-in-hold-models': 12_000, 'stand-in-hold-start': 20_000 }
// Longer than the chat column, and colored as an extension colors it for a terminal.
const LONG_STATUS = `\u001b[32m3 servers connected:\u001b[39m ${'github, linear, sentry, '.repeat(8)}postgres`

const argv = process.argv.slice(2)
const agentDir = process.env.PI_CODING_AGENT_DIR
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const flag = (name) => {
  const at = argv.indexOf(name)
  return at === -1 ? undefined : argv[at + 1]
}
const exitAfterOutput = (code) => process.stdout.write('', () => process.exit(code))

function fail(message) {
  process.stderr.write(`${message}\n`)
  process.exitCode = 1
}

async function gate(name) {
  const file = path.join(agentDir, name)
  const deadline = Date.now() + GATE_CAP_MS[name]
  while (fs.existsSync(file) && Date.now() < deadline) {
    await sleep(50)
  }
}

async function listModels() {
  await gate('stand-in-hold-models')
  const rows = [['provider', 'model', 'context', 'max-out', 'thinking', 'images']]
  for (const model of MODELS) {
    rows.push([
      model.provider,
      model.id,
      `${model.contextWindow / 1000}K`,
      `${model.maxTokens / 1000}K`,
      model.reasoning ? 'yes' : 'no',
      'no'
    ])
  }
  process.stdout.write(`${rows.map((row) => row.join('  ')).join('\n')}\n`)
}

function readEntries(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

/** The conversation file, written from the first message on, as Pi does. */
function openSession() {
  const resumed = flag('--session')
  const forked = flag('--fork')
  const sourced = resumed && fs.existsSync(resumed) ? resumed : forked
  const entries = sourced ? readEntries(sourced) : []
  const id = resumed && entries[0]?.id ? entries[0].id : randomUUID()
  const started = new Date().toISOString()
  const folder = `--${process.cwd().replace(/^\//, '').replaceAll('/', '-')}--`
  const file =
    resumed ??
    path.join(agentDir, 'sessions', folder, `${started.replace(/[:.]/g, '-')}_${id}.jsonl`)
  const messages = entries.filter((entry) => entry.type === 'message').map((entry) => entry.message)

  const append = (entry) => fs.appendFileSync(file, `${JSON.stringify(entry)}\n`)
  const entryFor = (message) => ({
    type: 'message',
    id: randomUUID(),
    parentId: null,
    timestamp: new Date().toISOString(),
    message
  })
  const create = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    append({ type: 'session', version: 3, id, timestamp: started, cwd: process.cwd() })
  }
  if (forked) {
    create()
    messages.forEach((message) => append(entryFor(message)))
  }
  return {
    id,
    file,
    messages,
    persist(message) {
      if (!fs.existsSync(file)) {
        create()
      }
      messages.push(message)
      append(entryFor(message))
    }
  }
}

function serve() {
  const session = openSession()
  let model = MODELS[0]
  let thinkingLevel = 'medium'
  let run = null
  let dialog = null

  const send = (record) => process.stdout.write(`${JSON.stringify(record)}\n`)
  // Quirky sends prompts without an id and reads their replies in order.
  const reply = (request, outcome) =>
    send({
      ...(request.id === undefined ? {} : { id: request.id }),
      type: 'response',
      command: request.type,
      ...outcome
    })
  const succeed = (request, data) =>
    reply(request, { success: true, ...(data === undefined ? {} : { data }) })
  const refuse = (request, error) => reply(request, { success: false, error })
  /** An empty text takes the status away. */
  const status = (statusKey, statusText) =>
    send({
      type: 'extension_ui_request',
      id: randomUUID(),
      method: 'setStatus',
      statusKey,
      statusText
    })

  const message = (body) => {
    send({ type: 'message_start', message: body })
    send({ type: 'message_end', message: body })
    session.persist(body)
  }
  const userMessage = (text) =>
    message({ role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() })

  const usage = { input: 20, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 30 }
  const assistantShape = (content, stopReason) => ({
    role: 'assistant',
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage,
    stopReason,
    timestamp: Date.now()
  })

  /** An assistant message streamed word by word; `end` closes it with what was said. */
  function openReply(current) {
    let text = ''
    send({ type: 'message_start', message: assistantShape([], 'pending') })
    const delta = (event) =>
      send({
        type: 'message_update',
        usage,
        assistantMessageEvent: { contentIndex: 0, ...event }
      })
    delta({ type: 'text_start' })
    return {
      say(words) {
        text += words
        delta({ type: 'text_delta', delta: words })
      },
      end() {
        delta({ type: 'text_end', content: text })
        const body = {
          ...assistantShape([{ type: 'text', text }], current.aborted ? 'aborted' : 'stop'),
          ...(current.aborted ? { errorMessage: 'Request was aborted' } : {})
        }
        send({ type: 'message_end', message: body })
        session.persist(body)
        current.last = body
      }
    }
  }

  async function answer(current, text) {
    const open = openReply(current)
    for (const word of text.split(/(?<= )/)) {
      if (current.aborted) {
        break
      }
      open.say(word)
      await sleep(15)
    }
    open.end()
  }

  async function streamUntilStopped(current) {
    status('mcp', LONG_STATUS)
    let open = openReply(current)
    open.say('Working on it. ')
    // About two minutes, so a test that never stops it still ends.
    for (let tick = 0; tick < 600 && !current.aborted; tick++) {
      await sleep(200)
      const added = current.queued.shift()
      if (added === undefined) {
        open.say('still working ')
        continue
      }
      open.end()
      send({ type: 'turn_end', message: current.last, toolResults: [] })
      send({ type: 'turn_start' })
      send({ type: 'queue_update', steering: [], followUp: [] })
      userMessage(added)
      status('todo', '2 of 2 done')
      status('mcp', '')
      open = openReply(current)
      open.say(`Also noted: ${added}. `)
    }
    open.end()
  }

  async function askColor(current) {
    const id = randomUUID()
    const answered = new Promise((resolve) => {
      dialog = { id, resolve }
    })
    send({
      type: 'extension_ui_request',
      id,
      method: 'select',
      title: 'Which color should the button be?',
      options: ['Blue', 'Green']
    })
    const response = await answered
    dialog = null
    if (typeof response.value === 'string') {
      await answer(current, `You chose ${response.value}.`)
    }
  }

  async function crash(current) {
    openReply(current).say('Starting. ')
    process.stderr.write('stand-in crashed on request\n')
    exitAfterOutput(1)
    await new Promise(() => {})
  }

  async function respondTo(current, text) {
    userMessage(text)
    if (/\bcrash\b/i.test(text)) {
      await crash(current)
    } else if (/\bslow\b/i.test(text)) {
      await streamUntilStopped(current)
    } else if (/\bask\b/i.test(text)) {
      await askColor(current)
    } else if (/\bbackground\b/i.test(text)) {
      await answer(current, 'Started a background job.')
      current.startsOwnRun = true
    } else if (/what did i say first/i.test(text)) {
      const first = session.messages.find((entry) => entry.role === 'user')
      await answer(current, `You first said: ${first.content[0].text}`)
    } else {
      await answer(current, `Stand-in reply to: ${text}`)
    }
  }

  async function finishedJob(current) {
    message({
      role: 'custom',
      customType: 'stand-in-job',
      content: 'background job finished',
      display: true,
      details: { jobId: 'job-1' },
      timestamp: Date.now()
    })
    await answer(current, 'The background job finished.')
  }

  function startRun(script) {
    const current = { aborted: false, queued: [], last: null, startsOwnRun: false }
    run = current
    send({ type: 'agent_start' })
    send({ type: 'turn_start' })
    current.done = script(current).then(() => {
      send({ type: 'turn_end', message: current.last, toolResults: [] })
      send({ type: 'agent_end', messages: [], willRetry: false })
      run = null
      send({ type: 'agent_settled', aborted: current.aborted })
      const next = current.queued.shift()
      if (next !== undefined && !current.aborted) {
        startRun((following) => respondTo(following, next))
      } else if (current.startsOwnRun) {
        // Long enough for Quirky to close the turn the prompt opened.
        setTimeout(() => !run && startRun(finishedJob), 1_500)
      }
    })
  }

  function prompt(request) {
    if (run) {
      run.queued.push(request.message)
      send({ type: 'queue_update', steering: [request.message], followUp: [] })
      succeed(request, { disposition: 'queued' })
      return
    }
    succeed(request, { disposition: 'started' })
    status('todo', '1 of 2 done')
    startRun((current) => respondTo(current, request.message))
  }

  async function handle(request) {
    switch (request.type) {
      case 'prompt':
      case 'steer':
        prompt(request)
        return
      case 'abort':
        if (run) {
          run.aborted = true
          dialog?.resolve({ cancelled: true })
          await run.done
        }
        succeed(request)
        return
      case 'extension_ui_response':
        if (dialog && request.id === dialog.id) {
          dialog.resolve(request)
        }
        return
      case 'get_state':
        await gate('stand-in-hold-start')
        succeed(request, {
          model,
          thinkingLevel,
          isStreaming: run !== null,
          isCompacting: false,
          steeringMode: 'one-at-a-time',
          followUpMode: 'one-at-a-time',
          sessionFile: session.file,
          sessionId: session.id,
          messageCount: session.messages.length,
          pendingMessageCount: run?.queued.length ?? 0
        })
        return
      case 'get_available_models':
        succeed(request, { models: MODELS })
        return
      case 'get_commands':
        succeed(request, { commands: [] })
        return
      case 'get_session_stats':
        succeed(request, {
          contextUsage: {
            tokens: session.messages.length * usage.totalTokens,
            contextWindow: model.contextWindow
          }
        })
        return
      case 'set_model': {
        const picked = MODELS.find(
          (entry) => entry.provider === request.provider && entry.id === request.modelId
        )
        if (picked) {
          model = picked
          succeed(request, model)
        } else {
          refuse(request, `Model not found: ${request.provider}/${request.modelId}`)
        }
        return
      }
      case 'set_thinking_level':
        thinkingLevel = request.level
        succeed(request)
        return
      case 'compact':
        refuse(request, 'Nothing to compact (session too small)')
        return
      default:
        refuse(request, `Unknown command: ${request.type}`)
    }
  }

  let buffered = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    const lines = `${buffered}${chunk}`.split('\n')
    buffered = lines.pop()
    for (const line of lines.filter(Boolean)) {
      void handle(JSON.parse(line))
    }
  })
  process.stdin.on('end', () => exitAfterOutput(0))
}

function main() {
  if (argv.includes('--version')) {
    process.stdout.write(`Pi-Bolt ${VERSION}, Pi 1.10.0, darwin-arm64, JIT off\n`)
  }
  // Tests read which launches happened from here; a version check counts as one.
  if (agentDir) {
    fs.mkdirSync(agentDir, { recursive: true })
    fs.appendFileSync(
      path.join(agentDir, 'stand-in-launches.jsonl'),
      `${JSON.stringify({ args: argv, cwd: process.cwd() })}\n`
    )
  }
  if (argv.includes('--version')) {
    return
  }
  if (!agentDir) {
    fail('pi-bolt stand-in needs PI_CODING_AGENT_DIR')
  } else if (argv.includes('--list-models')) {
    void listModels()
  } else if (flag('--mode') === 'rpc') {
    serve()
  } else {
    fail(`pi-bolt stand-in can't run: ${argv.join(' ')}`)
  }
}

main()
