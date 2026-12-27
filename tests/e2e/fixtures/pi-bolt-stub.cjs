'use strict'

// Stands in for the `pi-bolt` program in end-to-end tests: Pi's RPC protocol over stdio, with
// scripted replies. It opens no connection and keeps everything under PI_CODING_AGENT_DIR.
//
// A prompt picks its script by a word in it: "slow" streams until stopped, "ask" opens a dialog,
// "background" starts a run of its own afterwards, "crash" exits mid-reply. The phrases in
// FILE_WORK change files in the working directory, as do "edit on your own" in a run of its own.
// Like a Pi extension, it also reports statuses: a todo count, and during a slow run a long colored
// one. Every prompt it receives is kept in stand-in-prompts.jsonl. "show the report" and
// "show the progress" call the `present` tool of the extension it was started with, and "show the
// coding <name>" calls it with that report of the shared coding fixtures. "let me choose from the
// coding <name>" also asks for the choice, and the message that brings it is answered with what the
// extension added to the request about it. "hand out two checks" calls the `delegate` tool, which
// starts this program once for each check.
//
// The extension also hears of each model request and message as Pi's hooks tell it. With
// PI_BOLT_STAND_IN_LISTED_MODEL the first model has that name at the provider whose list prices
// Quirky has, and each request writes a prompt cache that the next one never reads. With
// PI_BOLT_STAND_IN_REPLY_COST_USD Pi knows a price, and each reply costs that much.

const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { runPiExtension } = require('./pi-extension-runner.cjs')
const CODING_REPORTS = require('../../../src/shared/harness-bridge/report-templates/coding-report-fixtures.json')

const VERSION = process.env.PI_BOLT_STAND_IN_VERSION || '1.5.0'
const PLATFORM = process.env.PI_BOLT_STAND_IN_PLATFORM || 'darwin-arm64'
const LISTED_MODEL = process.env.PI_BOLT_STAND_IN_LISTED_MODEL
const MODELS = [
  { id: 'large', name: 'Stub Large', reasoning: true, contextWindow: 200_000, maxTokens: 32_000 },
  { id: 'small', name: 'Stub Small', reasoning: false, contextWindow: 128_000, maxTokens: 16_000 }
].map((model) => ({ ...model, provider: 'stub', api: 'openai-completions', input: ['text'] }))
if (LISTED_MODEL) {
  Object.assign(MODELS[0], { provider: 'anthropic', id: LISTED_MODEL })
}
const REPLY_COST_USD = Number(process.env.PI_BOLT_STAND_IN_REPLY_COST_USD || 0)
const CACHE_WRITE = LISTED_MODEL ? 900 : 0
// Each cap stays under the host deadline for that call, so a forgotten gate answers late, not never.
const GATE_CAP_MS = { 'stand-in-hold-models': 12_000, 'stand-in-hold-start': 20_000 }
// Longer than the chat column, and colored as an extension colors it for a terminal.
const LONG_STATUS = `\u001b[32m3 servers connected:\u001b[39m ${'github, linear, sentry, '.repeat(8)}postgres`

/** Pi's edit of numbered `export const <name>NN = N` lines, multiplying each value by 100. */
function bump(file, name, ...numbers) {
  const lineOf = (number, value) =>
    `export const ${name}${String(number).padStart(2, '0')} = ${value}\n`
  const edits = numbers.map((number) => ({
    oldText: lineOf(number, number),
    newText: lineOf(number, number * 100)
  }))
  return { name: 'edit', args: { path: file, edits } }
}
const writing = (file, content) => ({ name: 'write', args: { path: file, content } })
const running = (command) => ({ name: 'bash', args: { command } })

// The slow-CI improvements of FAB-83 as a plan: three steps a person can choose two of.
const IMPROVEMENTS = {
  template: 'plan.v1',
  title: 'Speed up the slow CI run',
  data: {
    items: [
      { id: 'cache-index', label: 'Cache the index (risk: stale reads; impact: 40% faster)' },
      {
        id: 'split-tests',
        label: 'Split the test suite (risk: flaky shards; impact: 25% faster)'
      },
      { id: 'docs-refresh', label: 'Docs pass (risk: none; impact: shorter onboarding)' }
    ],
    excluded: ['Replacing the CI provider'],
    risks: ['Cache keys could reuse stale results']
  }
}
// What a chat started fresh is sent, after everything of the earlier one that it takes along.
const FRESH_START = 'Start fresh on this request.'
// Fails three times, then succeeds unchanged: the fourth identical run is the recovery.
const RECOVER_COMMAND =
  'n=$(cat .recover-count 2>/dev/null || echo 0); n=$((n+1)); printf %s "$n" > .recover-count; if [ "$n" -lt 4 ]; then exit 3; fi'

const FILE_WORK = {
  ...Object.fromEntries(
    Object.entries(CODING_REPORTS).map(([name, args]) => [
      `show the coding ${name}`,
      { reply: `The coding ${name} is above.`, calls: [{ name: 'present', args }] }
    ])
  ),
  ...Object.fromEntries(
    Object.entries(CODING_REPORTS).map(([name, args]) => [
      `let me choose from the coding ${name}`,
      {
        reply: `Waiting for your choice from the ${name}.`,
        calls: [{ name: 'present', args: { ...args, ask: true } }]
      }
    ])
  ),
  'show the coding improvements': {
    reply: 'The coding improvements are above.',
    calls: [{ name: 'present', args: IMPROVEMENTS }]
  },
  'propose that imports take their limit': {
    reply: 'Proposed.',
    calls: [
      {
        name: 'project_knowledge',
        args: {
          action: 'propose',
          kind: 'guidance',
          text: 'Imports take their limit from the settings.',
          confidence: 'high'
        }
      }
    ]
  },
  'let me choose from the coding improvements': {
    reply: 'Waiting for your choice from the improvements.',
    calls: [{ name: 'present', args: { ...IMPROVEMENTS, ask: true } }]
  },
  'offer three improvements in ordinary text': {
    reply:
      'Three improvements: cache-index (risk: stale reads; impact: 40% faster), split-tests (risk: flaky shards; impact: 25% faster), docs-refresh (risk: none; impact: shorter onboarding).',
    calls: []
  },
  'make a small change': {
    reply: 'Made a small change.',
    calls: [bump('src/retry.ts', 'retry', 3), bump('src/retry.test.ts', 'expected', 3)]
  },
  'make mixed changes': {
    reply: 'Made mixed changes.',
    calls: [
      bump('src/queue.ts', 'queue', 4, 20),
      writing('scripts/tmp-check.mjs', "console.log('checked')\n"),
      running("printf 'retry@4.1.1\\n' >> pnpm-lock.yaml")
    ]
  },
  'change many files': {
    reply: 'Changed many files.',
    calls: [
      ...['api', 'errors', 'index', 'pages'].map((name) => bump(`src/client/${name}.ts`, name, 3)),
      running('rm src/legacy.ts && mv src/old-name.ts src/new-name.ts')
    ]
  },
  'remove the retry limit': {
    reply: 'Removed the retry limit.',
    calls: [
      {
        name: 'edit',
        args: {
          path: 'src/reconnect.ts',
          edits: [{ oldText: '  if (attempts >= MAX_ATTEMPTS) return\n', newText: '' }]
        }
      },
      bump('src/queue.ts', 'queue', 4)
    ]
  },
  'run a command here': {
    reply: 'Ran a command here.',
    calls: [writing('notes.md', 'Built.\n'), running("printf 'built\\n' > build.log")]
  },
  'repeat the failing command': {
    reply: 'Repeated it.',
    calls: [running('exit 3'), running('exit 3'), running('exit 3')]
  },
  // Distinct from 'repeat the failing command' above: routing takes the first entry whose
  // phrase the prompt includes, so a longer repeat phrase would never be reached.
  'hammer the failing command thirty times': {
    reply: 'Repeated it many times.',
    calls: Array.from({ length: 30 }, () => running('exit 3'))
  },
  'fail then recover': {
    reply: 'Recovered it.',
    // The leading rm makes repeated runs in one workspace start from the same counter.
    calls: [
      running('rm -f .recover-count'),
      running(RECOVER_COMMAND),
      running(RECOVER_COMMAND),
      running(RECOVER_COMMAND),
      running(RECOVER_COMMAND)
    ]
  },
  'inspect the progress': {
    reply: 'Inspected.',
    calls: [{ name: 'inspect_progress', args: {} }]
  },
  'hand out two checks': {
    reply: 'Both checks are back.',
    calls: [
      {
        name: 'delegate',
        args: {
          action: 'start',
          tasks: [
            {
              kind: 'investigate',
              title: 'The retry limit',
              question: 'Please look for the retry limit.',
              deliverable: 'The limit, with its file and line.',
              paths: ['src/reconnect.ts']
            },
            {
              kind: 'investigate',
              title: 'The import queue',
              question: 'Is the import queue too slow?',
              deliverable: 'What holds the queue up.',
              paths: ['src/queue.ts']
            }
          ]
        }
      }
    ]
  },
  'look for the retry limit': {
    reply: 'It stops after 3 attempts: src/reconnect.ts, line 1.',
    calls: [{ name: 'read', args: { path: 'src/reconnect.ts' } }]
  },
  'show the progress': {
    reply: 'The progress is above.',
    calls: [{ name: 'present', args: { template: 'progress.v1', title: 'Fixing the retry' } }]
  },
  'show the report': {
    reply: 'The report is above.',
    calls: [
      {
        name: 'present',
        args: {
          title: 'Bundle size',
          summary: 'The bundle grew by 38 KB, mostly from one new dependency.',
          sections: [
            {
              metrics: [
                { label: 'Total', value: '412 KB', delta: '+38 KB', tone: 'bad' },
                { label: 'Packages', value: '61', delta: '+1' }
              ]
            },
            {
              title: 'By package',
              table: {
                columns: ['Package', 'Before', 'After'],
                rows: [
                  ['date-fns-tz', '0 KB', '21 KB'],
                  ['zxcvbn', '14 KB', '31 KB']
                ]
              }
            },
            {
              title: 'Options',
              comparison: {
                columns: ['Keep it', 'Replace it'],
                rows: [
                  { label: 'Size', cells: ['+38 KB', '+4 KB'], highlight: ['Replace it'] },
                  { label: 'Work', cells: ['None', 'One day'], highlight: ['Keep it'] }
                ]
              }
            },
            { title: 'Checks', status: [{ label: 'Build', state: 'ok' }] },
            { title: 'Files', files: [{ path: 'package.json', status: 'modified' }] }
          ]
        }
      }
    ]
  },
  // The spec writes the script, which runs `quirky view` as an agent's shell would.
  'publish a decision': {
    reply: 'The decision card is ready.',
    calls: [running('. "$PI_CODING_AGENT_DIR/publish-decision.sh"')]
  }
}

/** What each of Pi's tools does in the working directory, and the text it answers with. */
const TOOLS = {
  read: ({ path: file }) => fs.readFileSync(file, 'utf8'),
  edit({ path: file, edits }) {
    let text = fs.readFileSync(file, 'utf8')
    for (const { oldText, newText } of edits) {
      if (!text.includes(oldText)) {
        throw new Error(`Could not find the exact text in ${file}.`)
      }
      text = text.replace(oldText, () => newText)
    }
    fs.writeFileSync(file, text)
    return `Successfully replaced ${edits.length} block(s) in ${file}.`
  },
  write({ path: file, content }) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
    return `Successfully wrote to ${file}`
  },
  bash: ({ command }) =>
    execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' }) || '(no output)'
}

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

/** What Pi sends once a compaction entry replaced the earlier history with its summary. */
function messagesOf(entries) {
  const messages = []
  for (const entry of entries) {
    if (entry.type === 'message') {
      messages.push(entry.message)
    } else if (entry.type === 'compaction') {
      const kept = messages.slice(-2)
      messages.length = 0
      messages.push(
        {
          role: 'compactionSummary',
          summary: entry.summary,
          timestamp: Date.parse(entry.timestamp)
        },
        ...kept
      )
    }
  }
  return messages
}

/** The conversation file, written from the first message on, as Pi does. */
function openSession() {
  const resumed = flag('--session')
  const forked = flag('--fork')
  const existed = Boolean(resumed && fs.existsSync(resumed))
  const sourced = existed ? resumed : forked
  const stored = sourced ? readEntries(sourced) : []
  const id = resumed && stored[0]?.id ? stored[0].id : randomUUID()
  const started = new Date().toISOString()
  const folder = `--${process.cwd().replace(/^\//, '').replaceAll('/', '-')}--`
  const file =
    resumed ??
    path.join(agentDir, 'sessions', folder, `${started.replace(/[:.]/g, '-')}_${id}.jsonl`)
  const prior = stored.filter((entry) => entry.type !== 'session')
  const entries = [...prior]
  const messages = messagesOf(entries)

  const append = (entry) => fs.appendFileSync(file, `${JSON.stringify(entry)}\n`)
  const add = (message) => {
    const entry = {
      type: 'message',
      id: randomUUID(),
      parentId: entries.at(-1)?.id ?? null,
      timestamp: new Date().toISOString(),
      message
    }
    entries.push(entry)
    append(entry)
  }
  const create = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    append({ type: 'session', version: 3, id, timestamp: started, cwd: process.cwd() })
  }
  if (forked) {
    create()
    prior.forEach(append)
  }
  return {
    id,
    file,
    entries,
    messages,
    sessionReason: forked ? 'fork' : existed ? 'resume' : 'startup',
    persist(message) {
      if (!fs.existsSync(file)) {
        create()
      }
      messages.push(message)
      add(message)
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
  const extensionLoaded = runPiExtension(flag('-e'), {
    sessionFile: session.file,
    entries: () => session.entries,
    setStatus: status,
    ownTools: argv.includes('--no-builtin-tools') ? [] : Object.keys(TOOLS),
    sessionReason: session.sessionReason
  })

  /** Reports a message to Quirky, and to the extension as Pi's hooks do. */
  const tell = async (type, body) => {
    send({ type, message: body })
    const extension = await extensionLoaded
    await extension.emit(type, { message: body })
  }
  const message = async (body) => {
    await tell('message_start', body)
    await tell('message_end', body)
    session.persist(body)
  }
  async function askModel() {
    const extension = await extensionLoaded
    const messages = await extension.messagesFor(session.messages)
    if (extension.aborted()) {
      return false
    }
    const payload = { system: 'You are a stand-in.', messages }
    const lines = []
    for (const entry of messages) {
      lines.push(JSON.stringify(entry))
    }
    fs.appendFileSync(
      path.join(agentDir, 'stand-in-requests.jsonl'),
      `${JSON.stringify({ messages: lines })}\n`
    )
    await extension.emit('before_provider_request', { payload })
    return true
  }
  const userMessage = (text) =>
    message({ role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() })

  const usage = {
    input: 20,
    output: 10,
    cacheRead: 0,
    cacheWrite: CACHE_WRITE,
    totalTokens: 30 + CACHE_WRITE,
    ...(REPLY_COST_USD ? { cost: { total: REPLY_COST_USD } } : {})
  }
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
  async function openReply(current) {
    let text = ''
    if (!(await askModel())) {
      return null
    }
    await tell('message_start', assistantShape([], 'pending'))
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
      async end() {
        delta({ type: 'text_end', content: text })
        const body = {
          ...assistantShape([{ type: 'text', text }], current.aborted ? 'aborted' : 'stop'),
          ...(current.aborted ? { errorMessage: 'Request was aborted' } : {})
        }
        await tell('message_end', body)
        session.persist(body)
        current.last = body
      }
    }
  }

  async function answer(current, text) {
    const open = await openReply(current)
    if (!open) {
      return
    }
    for (const word of text.split(/(?<= )/)) {
      if (current.aborted) {
        break
      }
      open.say(word)
      await sleep(15)
    }
    await open.end()
  }

  async function streamUntilStopped(current) {
    status('mcp', LONG_STATUS)
    let open = await openReply(current)
    if (!open) {
      return
    }
    open.say('Working on it. ')
    // About two minutes, so a test that never stops it still ends.
    for (let tick = 0; tick < 600 && !current.aborted; tick++) {
      await sleep(200)
      const added = current.queued.shift()
      if (added === undefined) {
        open.say('still working ')
        continue
      }
      await open.end()
      send({ type: 'turn_end', message: current.last, toolResults: [] })
      send({ type: 'turn_start' })
      send({ type: 'queue_update', steering: [], followUp: [] })
      await userMessage(added)
      status('todo', '2 of 2 done')
      status('mcp', '')
      open = await openReply(current)
      if (!open) {
        return
      }
      open.say(`Also noted: ${added}. `)
    }
    await open.end()
  }

  /** One tool call as Pi reports it: the assistant's request, the execution, then its result. */
  async function callTool(current, { name, args }) {
    const toolCallId = `call-${randomUUID()}`
    const request = assistantShape(
      [{ type: 'toolCall', id: toolCallId, name, arguments: args }],
      'toolUse'
    )
    if (!(await askModel())) {
      return
    }
    await message(request)
    send({ type: 'tool_execution_start', toolCallId, toolName: name, args })
    const extension = await extensionLoaded
    await extension.emit('tool_execution_start', { toolCallId, toolName: name, args })
    await extension.emit('tool_call', { toolCallId, toolName: name, input: args })
    let content
    let details = {}
    let isError = false
    let ran = false
    const startedAt = Date.now()
    try {
      if (extension.has(name)) {
        ran = true
        const answer = await extension.call(name, toolCallId, args)
        content = answer.content
        details = answer.details
        isError = answer.isError === true
      } else if (typeof TOOLS[name] === 'function') {
        ran = true
        content = [{ type: 'text', text: TOOLS[name](args) }]
      } else {
        content = [{ type: 'text', text: `Unknown tool: ${name}` }]
        isError = true
      }
    } catch (error) {
      content = [{ type: 'text', text: error.message }]
      isError = true
    }
    const ended = {
      toolCallId,
      toolName: name,
      isError,
      ...(ran ? { durationMs: Date.now() - startedAt } : {}),
      result: { content, details }
    }
    await extension.emit('tool_result', { ...ended, input: args, content, details })
    await extension.emit('tool_execution_end', ended)
    send({ type: 'tool_execution_end', ...ended })
    const result = {
      role: 'toolResult',
      toolCallId,
      toolName: name,
      content,
      details,
      isError,
      timestamp: Date.now()
    }
    await message(result)
    current.last = request
    send({ type: 'turn_end', message: request, toolResults: [result] })
    send({ type: 'turn_start' })
    return { details, isError }
  }

  /**
   * Fails, writes a test-specific marker through the builtin write tool, then the same
   * command passes unchanged. The mutation and the final pass must really succeed, or
   * this answers Fix failed. instead of claiming success.
   */
  async function fixThenPass(current) {
    await callTool(current, running('rm -f .recover-count'))
    const first = await callTool(current, running(RECOVER_COMMAND))
    const mutation = await callTool(current, writing('src/fix-marker.txt', 'fixed\n'))
    const second = await callTool(current, running(RECOVER_COMMAND))
    const third = await callTool(current, running(RECOVER_COMMAND))
    const last = await callTool(current, running(RECOVER_COMMAND))
    const ok =
      first &&
      first.isError === true &&
      mutation &&
      !mutation.isError &&
      second &&
      second.isError === true &&
      third &&
      third.isError === true &&
      last &&
      last.isError === false
    await answer(current, ok ? 'Fixed and passed.' : 'Fix failed.')
  }

  /**
   * Compares the exact seeded controls, with no fallback: a bash failure with no
   * intervention, a later success whose intervention stays unverified (and so must be
   * absent from recoveries), plus a distinct unrelated successful timeline attempt.
   */
  async function compareHistory(current, text) {
    const timeline = await callTool(current, { name: 'inspect_timeline', args: { limit: 50 } })
    const recoveries = await callTool(current, {
      name: 'find_recoveries',
      args: { failureTool: 'bash' }
    })
    const similar = await callTool(current, {
      name: 'find_similar_runs',
      args: { failureTool: 'bash' }
    })
    const attempts =
      timeline && timeline.details && timeline.details.kind === 'ok'
        ? timeline.details.attempts
        : null
    const recMatches =
      recoveries && recoveries.details && recoveries.details.kind === 'ok'
        ? recoveries.details.matches
        : null
    const simMatches =
      similar && similar.details && similar.details.kind === 'ok' ? similar.details.matches : null
    const stateOf = (r) =>
      r && r.details && r.details.kind === 'unavailable'
        ? `unavailable:${r.details.reason}`
        : (r?.details?.kind ?? 'missing')
    if (!attempts || !recMatches || !simMatches) {
      await answer(
        current,
        `Controls missing. timeline=${stateOf(timeline)} recoveries=${stateOf(recoveries)} similar=${stateOf(similar)}`
      )
      return
    }
    const keyOf = (ref) => `${ref.run}:${ref.attempt}`
    const failedMatch = simMatches.find(
      (match) =>
        match.failureTools.includes('bash') &&
        (match.recovery === 'no-intervention' || match.recovery === 'failed-intervention')
    )
    const misleadingMatch = simMatches.find((match) => match.recovery === 'unverified')
    if (!failedMatch || !misleadingMatch) {
      const tally = {}
      for (const match of simMatches) {
        const verdict = match.recovery ?? 'none'
        tally[verdict] = (tally[verdict] ?? 0) + 1
      }
      await answer(
        current,
        `Controls missing. attempts=${attempts.length} similar=${simMatches.length} recoveries=${recMatches.length} verdicts=${Object.entries(
          tally
        )
          .map(([verdict, count]) => `${verdict}:${count}`)
          .join(',')}`
      )
      return
    }
    const controlKeys = new Set([keyOf(failedMatch.ref), keyOf(misleadingMatch.ref)])
    if (recMatches.some((match) => controlKeys.has(keyOf(match.ref)))) {
      await answer(
        current,
        `Controls missing. recoveriesContainControl=true recoveries=${recMatches.length}`
      )
      return
    }
    const simKeys = new Set(simMatches.map((match) => keyOf(match.ref)))
    const parsed =
      /compare the failed and passing runs ([A-Za-z0-9][A-Za-z0-9:._-]{0,127}) ([A-Za-z0-9][A-Za-z0-9:._-]{0,127})/.exec(
        text
      )
    if (!parsed) {
      await answer(current, 'Controls missing. unrelatedRef=unparsed')
      return
    }
    const unrelatedRef = { run: parsed[1], attempt: parsed[2] }
    const unrelatedKey = keyOf(unrelatedRef)
    const unrelatedKnown =
      attempts.some((attempt) => keyOf(attempt.ref) === unrelatedKey) &&
      !controlKeys.has(unrelatedKey) &&
      !simKeys.has(unrelatedKey) &&
      !recMatches.some((match) => keyOf(match.ref) === unrelatedKey)
    if (!unrelatedKnown) {
      await answer(
        current,
        `Controls missing. unrelatedKnown=false attempts=${attempts.length} similar=${simMatches.length} recoveries=${recMatches.length}`
      )
      return
    }
    const compared = await callTool(current, {
      name: 'compare_runs',
      args: {
        leftRun: failedMatch.ref.run,
        leftAttempt: failedMatch.ref.attempt,
        rightRun: misleadingMatch.ref.run,
        rightAttempt: misleadingMatch.ref.attempt
      }
    })
    await answer(
      current,
      compared && compared.details && compared.details.kind === 'ok'
        ? 'Compared them.'
        : 'Comparison unavailable.'
    )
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
    const open = await openReply(current)
    if (!open) {
      return
    }
    open.say('Starting. ')
    process.stderr.write('stand-in crashed on request\n')
    exitAfterOutput(1)
    await new Promise(() => {})
  }

  /** What the extension says about the choice in the newest message: its rows and its guards. */
  async function chosenRows() {
    const extension = await extensionLoaded
    const last = (await extension.messagesFor(session.messages)).at(-1)
    const added = session.messages.includes(last) ? '' : last.content[0].text
    const rows = added.match(/^- (Chosen|Not chosen): .*$/gm) ?? []
    const guards =
      added.match(/^(Do only what they chose.*|This choice passes no check.*)$/gm) ?? []
    if (rows[0]) {
      if (guards[0]) {
        rows[rows.length - 1] += `. ${guards.join(' ')}`
      }
    }
    return rows
  }

  async function respondTo(current, text) {
    await userMessage(text)
    const extension = await extensionLoaded
    if (extension.aborted()) {
      return
    }
    const chosen = await chosenRows()
    if (chosen.length > 0) {
      await answer(current, `${chosen.map((row) => row.slice(2)).join('. ')}.`)
      return
    }
    const work = Object.entries(FILE_WORK).find(([phrase]) => text.includes(phrase))?.[1]
    if (text.includes('I choose cache-index and docs-refresh')) {
      await answer(current, 'Chosen: cache-index, docs-refresh. Not chosen: split-tests.')
      return
    }
    const checkIn = /check in (\w+)/.exec(text)
    if (text.includes(FRESH_START)) {
      await answer(current, 'Took the request up again.')
    } else if (/\bcrash\b/i.test(text)) {
      await crash(current)
    } else if (/\bslow\b/i.test(text)) {
      await streamUntilStopped(current)
    } else if (/\bask\b/i.test(text)) {
      await askColor(current)
    } else if (/\bbackground\b/i.test(text)) {
      await answer(current, 'Started a background job.')
      current.ownRun = finishedJob
    } else if (/edit on your own/.test(text)) {
      await answer(current, 'Started a background edit.')
      current.ownRun = finishedEdit
    } else if (text.includes('fail, fix, then pass')) {
      await fixThenPass(current)
    } else if (text.includes('compare the failed and passing runs')) {
      await compareHistory(current, text)
    } else if (work) {
      let proseFallback = false
      for (const call of work.calls) {
        const outcome = await callTool(current, call)
        if (call.name === 'present') {
          if (outcome) {
            if (outcome.isError) {
              proseFallback = text.includes('improvements')
            } else if (outcome.details) {
              proseFallback =
                outcome.details.status === 'unavailable'
                  ? text.includes('improvements')
                  : proseFallback
            }
          }
        }
      }
      await answer(
        current,
        proseFallback
          ? 'Three improvements: cache-index (risk: stale reads; impact: 40% faster), split-tests (risk: flaky shards; impact: 25% faster), docs-refresh (risk: none; impact: shorter onboarding).'
          : work.reply
      )
    } else if (checkIn) {
      // Not an echo: the prompt may carry Quirky's note ahead of the words.
      await answer(current, `Checked in: ${checkIn[1]}`)
    } else if (/what did i say first/i.test(text)) {
      const first = session.messages.find((entry) => entry.role === 'user')
      await answer(current, `You first said: ${first.content[0].text}`)
    } else {
      await answer(current, `Stand-in reply to: ${text}`)
    }
  }

  const jobMessage = (content) =>
    message({
      role: 'custom',
      customType: 'stand-in-job',
      content,
      display: true,
      details: { jobId: 'job-1' },
      timestamp: Date.now()
    })

  async function finishedJob(current) {
    await jobMessage('background job finished')
    await answer(current, 'The background job finished.')
  }

  async function finishedEdit(current) {
    await jobMessage('background edit started')
    // Quirky snapshots an agent's own turn as it opens; the edit must not get there first.
    await sleep(2_000)
    await callTool(current, bump('src/notes.ts', 'note', 3))
    await answer(current, 'The background edit is done.')
  }

  function startRun(script) {
    const current = { aborted: false, queued: [], last: null, ownRun: null }
    run = current
    const begin = async () => {
      const extension = await extensionLoaded
      await extension.emit('before_agent_start')
      send({ type: 'agent_start' })
      send({ type: 'turn_start' })
      await extension.emit('agent_start')
      await script(current)
      return extension
    }
    current.done = begin().then(async (extension) => {
      send({ type: 'turn_end', message: current.last, toolResults: [] })
      send({ type: 'agent_end', messages: [], willRetry: false })
      await extension.emit('agent_settled')
      run = null
      send({ type: 'agent_settled', aborted: current.aborted || extension.aborted() })
      if (extension.aborted()) {
        current.ownRun = null
      }
      const next = current.queued.shift()
      if (next !== undefined && !current.aborted) {
        startRun((following) => respondTo(following, next))
      } else if (current.ownRun) {
        // Long enough for Quirky to close the turn the prompt opened.
        setTimeout(() => !run && startRun(current.ownRun), 1_500)
      }
    })
  }

  function prompt(request) {
    fs.appendFileSync(
      path.join(agentDir, 'stand-in-prompts.jsonl'),
      `${JSON.stringify({ message: request.message })}\n`
    )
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

  /** What the whole session has used, as Pi adds it up. */
  const spent = () => {
    const replies = session.messages.filter((entry) => entry.role === 'assistant').length
    return { cost: replies * REPLY_COST_USD, tokens: { total: replies * usage.totalTokens } }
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
          },
          ...(REPLY_COST_USD ? spent() : {})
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
      case 'compact': {
        // Pi refuses a session too small to summarize; enough history compacts for real:
        // a saved compaction entry, the extension told, and the summary leading the next build.
        if (run || !(session.messages.length >= 4)) {
          refuse(request, 'Nothing to compact (session too small)')
          return
        }
        const extension = await extensionLoaded
        await extension.emit('session_before_compact', { reason: 'manual', willRetry: false })
        const keptEntries = session.entries.filter((entry) => entry.type === 'message').slice(-2)
        const entry = {
          type: 'compaction',
          id: randomUUID(),
          parentId: session.entries.at(-1)?.id ?? null,
          timestamp: new Date().toISOString(),
          summary: 'Earlier work was summarized by the stand-in.',
          tokensBefore: session.messages.length * usage.totalTokens,
          firstKeptEntryId: keptEntries[0]?.id ?? null
        }
        session.entries.push(entry)
        fs.appendFileSync(session.file, `${JSON.stringify(entry)}\n`)
        const kept = session.messages.slice(-2)
        session.messages.length = 0
        session.messages.push(
          {
            role: 'compactionSummary',
            summary: entry.summary,
            timestamp: Date.parse(entry.timestamp)
          },
          ...kept
        )
        await extension.emit('session_compact', { compactionEntry: entry, reason: 'manual' })
        succeed(request, {
          summary: entry.summary,
          tokensBefore: entry.tokensBefore,
          tokensAfter: session.messages.length * usage.totalTokens
        })
        return
      }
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
    process.stdout.write(`Pi-Bolt ${VERSION}, Pi 1.10.0, ${PLATFORM}, JIT off\n`)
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
