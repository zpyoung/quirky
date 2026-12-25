import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  createMemoryTrajectory,
  projectTrajectory
} from '../../../src/packages/plugin-sdk/trajectory.js'
import { buildExtension, eventually, openHost } from './harness-bridge-host.mjs'

/** In everything a chat could leak: a prompt, a tool's arguments and output, a path, an error. */
export const MARKER = 'zebra-quartz'
export const TRACE_STATUS = 'status:quirky:trajectory'
const FINGERPRINT_KEY = 'a-key-only-this-check-has-0123456789'
const LAST_PAGE = 5000

/** The shipped extension, writing down every connection it tries and every frame it sends, with ways
 *  to break its connection. */
export const WATCHED_EXTENSION = `
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { Socket } from 'node:net'
import shipped from './pi-bolt'
const file = (name) => process.env.PI_CODING_AGENT_DIR + '/' + name
const { connect, on, write } = Socket.prototype
let bridge
let answerLost = false
// Sent once more after the answer, for until then Quirky takes a repeat for the call it works on.
const unanswered = new Map()
const until = async (name) => {
  while (!existsSync(file(name))) await new Promise((resolve) => setTimeout(resolve, 20))
}
// The model is reached through a port; only a local socket has none.
Socket.prototype.connect = function (...args) {
  const [to] = args.flat()
  if (typeof to !== 'number' && !to?.port) {
    appendFileSync(file('connections'), '.')
  }
  return connect.apply(this, args)
}
Socket.prototype.write = function (chunk, ...rest) {
  if (/^{"type":"(hello|request|event)"/.test(String(chunk))) {
    bridge = this
    appendFileSync(file('frames'), chunk)
    if (existsSync(file('send-again'))) {
      write.call(this, chunk)
      for (const line of String(chunk).trim().split('\\n')) {
        unanswered.set(JSON.parse(line).id, line)
      }
    }
  }
  return write.call(this, chunk, ...rest)
}
Socket.prototype.on = function (name, listener) {
  return on.call(this, name, name !== 'data' ? listener : (chunk) => {
    if (/"fingerprintKey":|"open":false/.test(String(chunk))) {
      setTimeout(() => appendFileSync(file('answers'), '.'), 0)
    }
    if (!answerLost && existsSync(file('lose-an-answer')) && /"lost":/.test(String(chunk))) {
      answerLost = true
      this.destroy()
    } else {
      listener(chunk)
      for (const [id, line] of unanswered) {
        if (String(chunk).includes('"id":"' + id + '"')) {
          unanswered.delete(id)
          write.call(this, line + '\\n')
        }
      }
    }
  })
}
export default (pi) => {
  appendFileSync(file('loads'), '.')
  writeFileSync(file('pid'), String(process.pid))
  shipped(pi)
  pi.registerTool({
    name: 'cut_connection', label: 'Cut', description: 'Cut',
    parameters: { type: 'object', properties: { after: { type: 'string' } } },
    execute: async (_id, { after }) => {
      if (after) await until(after)
      bridge?.destroy()
      return { content: [{ type: 'text', text: 'cut' }], details: {} }
    }
  })
}
`

/** Stand-ins for what a user installs: a permission gate, a subagents extension, a tool that doesn't
 *  stop when told to and one whose first call always fails, `first` or `last` of two in a message. */
export const USER_EXTENSION = `
import { existsSync, writeFileSync } from 'node:fs'
const file = (name) => process.env.PI_CODING_AGENT_DIR + '/' + name
const when = async (name) => {
  while (!existsSync(file(name))) await new Promise((resolve) => setTimeout(resolve, 20))
}
const text = (value) => [{ type: 'text', text: value }]
export default (pi) => {
  pi.on('session_start', (_event, ctx) => ctx.ui.setStatus('mine', 'own extension running'))
  pi.on('tool_call', ({ toolName, input }) =>
    (toolName === 'bash' && input.command.startsWith('forbidden')) || input.status === 'refused'
      ? { block: true, reason: 'not allowed: ${MARKER}' } : undefined)
  pi.registerTool({
    name: 'Agent', label: 'Agent', description: 'Agent',
    parameters: { type: 'object', properties: {
      description: { type: 'string' }, id: { type: 'string' }, status: { type: 'string' } } },
    execute: async (_id, { id, status }, _signal, onUpdate) => {
      while (status === 'watched' && !existsSync(file('finish-' + id))) {
        onUpdate({ content: text('${MARKER}'), details: { status: 'running' } })
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      if (status !== 'background') {
        await new Promise((resolve) => setTimeout(resolve, 60))
        return { content: text('${MARKER}'), details: { status: status === 'watched' ? 'completed' : status, agentId: id } }
      }
      void when('finish-' + id).then(() => pi.sendMessage(
        { customType: 'subagent-notification', content: '${MARKER}', display: true,
          details: { id, status: 'completed' } },
        { triggerTurn: true }))
      return { content: text('${MARKER}'), details: { status, agentId: id } }
    }
  })
  pi.registerTool({
    name: 'stubborn', label: 'Stubborn', description: 'Stubborn',
    parameters: { type: 'object', properties: {} },
    execute: async () => {
      await new Promise((resolve) => setTimeout(resolve, 700))
      return { content: text('${MARKER}'), details: {} }
    }
  })
  const races = {}
  pi.registerTool({
    name: 'race', label: 'Race', description: 'Race',
    parameters: { type: 'object', properties: { fails: { type: 'string' } } },
    execute: async (_id, { fails }) => {
      races[fails] = (races[fails] ?? 0) + 1
      const call = races[fails]
      if (call <= 2 && (call === 1) === (fails === 'last')) {
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      if (call === 1) throw new Error('${MARKER}')
      return { content: text('${MARKER}'), details: {} }
    }
  })
  pi.registerCommand('squeeze', { description: '', handler: async (_args, ctx) => { ctx.compact() } })
  pi.registerCommand('back-to-first-reply', { description: '', handler: async (_args, ctx) => {
    const first = ctx.sessionManager.getEntries().find(({ message }) => message?.role === 'assistant')
    await ctx.navigateTree(first.id)
    writeFileSync(file('moved'), '')
  } })
  pi.registerCommand('load-again', { description: '', handler: async (_args, ctx) => { await ctx.reload() } })
}
`

export const bash = (command, more) => ({ name: 'bash', input: { command, ...more } })
export const agent = (id, status) => ({
  name: 'Agent',
  input: { description: MARKER, id, status }
})
export const race = (fails) => ({ name: 'race', input: { fails } })
export const isEnd = (type) => (event) => event.type === type && event.phase === 'ended'
export const over = (chat, count) => async () =>
  (await chat.turns()).filter(({ state }) => state !== 'running').length >= count

/** Answers each request the agent makes with the next reply; Pi's own summary requests get text. */
function scripted(replies) {
  const left = [...replies]
  return ({ body }) =>
    body.tools?.length
      ? (left.shift() ?? { text: `done ${MARKER}` })
      : { text: `summary ${MARKER}`, usage: { input_tokens: 40, output_tokens: 6 } }
}

/** One chat over the real program, with an in-memory consumer behind a gate that a check opens. */
export async function openTracedChat(
  host,
  { command, replies = [], modules, capabilities, ...options }
) {
  const memory = createMemoryTrajectory()
  const receipts = []
  const deliveries = []
  const details = []
  const trace = { open: true, hold: null, project: 'project-1', key: FINGERPRINT_KEY }
  const traces = () =>
    trace.open
      ? {
          scope: { project: trace.project, host: 'local', session: chat.sessionId },
          fingerprintKey: trace.key,
          recordToolDetails: (batch) => details.push(...batch),
          async accept(batch) {
            await trace.hold
            deliveries.push(structuredClone(batch))
            const answer = await memory.accept(batch)
            receipts.push(...answer)
            return answer
          }
        }
      : null
  const chat = await openHost(host, {
    command,
    extension: await buildExtension(WATCHED_EXTENSION),
    reply: scripted(replies),
    userExtension: USER_EXTENSION,
    ...options,
    capabilities: { plugins: null, traces, ...capabilities }
  })
  await chat.decide('extension', {
    modules: modules ?? ['run-summary', 'trajectory'],
    allowUntested: true
  })
  const events = () => readAll(memory, trace.project)
  const agentFile = (name) => path.join(chat.environment.PI_CODING_AGENT_DIR, name)
  const marks = (name) =>
    existsSync(agentFile(name)) ? readFileSync(agentFile(name), 'utf8').length : 0
  /** Does `work` and returns once Quirky has then said whether this process may be observed. */
  const answered = async (work) => {
    const before = marks('answers')
    await work()
    await eventually('an answer about collection', () => marks('answers') > before)
  }
  return {
    ...chat,
    trace,
    memory,
    receipts,
    /** Every batch the consumer was handed, repeated ones too. */
    deliveries,
    details,
    events,
    agentFile,
    graph: async () => projectTrajectory(await events()),
    /** Waits until the trace holds an event like `matches`. */
    recorded: (what, matches) =>
      eventually(`${what} in the trace`, async () => (await events()).find(matches)),
    settled: (count) =>
      eventually(
        `${count} settled turns in the trace`,
        async () => (await events()).filter(({ type }) => type === 'settlement').length >= count
      ),
    frames: () =>
      existsSync(agentFile('frames'))
        ? readFileSync(agentFile('frames'), 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line))
        : [],
    answered,
    /** How often the watched extension was loaded, and tried to reach a local socket. */
    loads: () => marks('loads'),
    connections: () => marks('connections'),
    /** Returns once Quirky answered, so a case sees all of what follows. */
    start: () => (modules ? chat.start() : answered(chat.start)),
    /** Ends Pi's process as a crash does, and returns once the host has seen that. */
    async kill() {
      process.kill(Number(chat.readAgentFile('pid')), 'SIGKILL')
      await eventually('the end of the turn', async () =>
        (await chat.turns()).every(({ state }) => state !== 'running')
      )
      await chat.stop()
    },
    reload: () => answered(() => chat.send('/load-again', () => true)),
    turnModuleOffAndOn: () =>
      answered(async () => {
        for (const on of [['run-summary'], ['run-summary', 'trajectory']]) {
          await chat.decide('extension', { modules: on, allowUntested: true })
        }
      }),
    backToFirstReply: () => chat.send('/back-to-first-reply', () => existsSync(agentFile('moved'))),
    signal: (name) => writeFileSync(agentFile(name), ''),
    async send(text, until) {
      await chat.send(`${text} ${MARKER}`, until)
    },
    command: chat.send,
    async close() {
      trace.hold = null
      await chat.close()
    }
  }
}

async function readAll(memory, project) {
  const events = []
  let cursor = null
  let more = true
  while (more && events.length < LAST_PAGE) {
    const page = await memory.history.read({ project, host: 'local', cursor, limit: 256 })
    events.push(...page.events)
    cursor = page.cursor
    more = page.more
  }
  return events
}

/** Every call and child of a trace with how it ended, and that each counts once. */
export function endings(graph, type) {
  return graph.attempts.flatMap(({ nodes }) =>
    nodes.filter((node) => node.type === type).map(({ outcome }) => outcome)
  )
}

/** Nothing the chat said, ran or read may be in what the extension sent or the trace holds. */
export async function assertSanitized(chat) {
  const kept = JSON.stringify([
    await chat.events(),
    chat.details,
    chat.frames().filter(({ module }) => module === 'trajectory')
  ])
  assert.ok(kept.length > 1000, 'there is a trace to look at')
  for (const secret of [MARKER, chat.project, chat.environment.HOME, 'not allowed', 'ENOENT']) {
    assert.ok(!kept.includes(secret), `the trace holds "${secret}"`)
  }
  const { rejected, conflicts } = await chat.memory.coverage()
  assert.deepEqual({ rejected, conflicts }, { rejected: 0, conflicts: 0 })
}

/** What a build leaves unknown, read from its own events: `field: reason`. Objective and workspace
 *  snapshot are left out, since they aren't Pi's to say. */
export function unknownFields(events) {
  const found = new Set()
  const visit = (value, name) => {
    if (typeof value?.unknown === 'string') {
      found.add(`${name}: ${value.unknown}`)
    } else if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      for (const [key, entry] of Object.entries(value)) {
        visit(entry, `${name}.${key}`)
      }
    }
  }
  for (const { type, phase, coverage, scope, snapshot: _never, ...fields } of events) {
    const name = phase ? `${type} ${phase}` : type
    const { branch, turn } = scope
    visit({ ...fields, scope: { branch, turn } }, name)
    for (const code of coverage.missing) {
      found.add(`${name}: ${code}`)
    }
  }
  return [...found].sort()
}
