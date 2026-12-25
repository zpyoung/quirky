import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  readTrajectoryEvent,
  TRAJECTORY_CAPABILITIES
} from '../../../src/packages/plugin-sdk/trajectory.js'
import { eventually, loadHost } from './harness-bridge-host.mjs'
import { openObservedChat, personOf, startObserve } from './observed-chat.mjs'
import { readVersions, STANDIN_MODEL_ID } from './probe-run.mjs'
import { over } from './trajectory-chat.mjs'

/** In every prompt, file and answer, and so in nothing Observe keeps or answers. */
const MARKER = 'zebra-quartz'
const FILE = 'notes.txt'
const LINES = Array.from({ length: 400 }, (_, at) => `${at + 1} ${MARKER} line`).join('\n')
/** Dollars for a million tokens, as Pi's own model list gives them. */
const PRICED = { cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } }
const LISTED_MODEL = 'claude-sonnet-4-5'

/** The user's own extension: a clock in the system prompt, another tool order, another model. */
const USER_EXTENSION = `
import { writeFileSync } from 'node:fs'
writeFileSync(process.env.PI_CODING_AGENT_DIR + '/pid', String(process.pid))
export default (pi) => {
  let clock = false
  let time = Date.UTC(2026, 0, 2, 3, 4, 5)
  const does = (name, handler) => pi.registerCommand(name, { description: '', handler: async (_args, ctx) => {
    await handler(ctx)
    ctx.ui.setStatus(name, 'done ' + Math.random())
  } })
  pi.on('before_agent_start', ({ systemPrompt }) => {
    time += 61_000
    return clock ? { systemPrompt: systemPrompt + '\\nThe time is ' + new Date(time).toISOString() } : undefined
  })
  does('start-clock', () => { clock = true })
  does('drop-read', () => pi.setActiveTools(pi.getActiveTools().filter((name) => name !== 'read')))
  does('take-read-back', () => pi.setActiveTools(['read', ...pi.getActiveTools()]))
  does('other-model', (ctx) => pi.setModel(ctx.modelRegistry.find('anthropic', '${LISTED_MODEL}')))
  does('squeeze', (ctx) => new Promise((resolve, reject) =>
    ctx.compact({ onComplete: resolve, onError: reject })))
  pi.registerTool({
    name: 'Agent', label: 'Agent', description: 'Agent',
    parameters: { type: 'object', properties: {} },
    execute: async (_id, _input, _signal, onUpdate) => {
      onUpdate({ content: [{ type: 'text', text: '${MARKER}' }], details: { status: 'running' } })
      return { content: [{ type: 'text', text: '${MARKER}' }], details: { status: 'completed', agentId: 'child' } }
    }
  })
}
`

const read = (more) => ({ name: 'read', input: { path: FILE, ...more } })
const usage = (input, output, cacheRead = 0, cacheWrite = 0) => ({
  usage: {
    input_tokens: input,
    output_tokens: output,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheWrite
  }
})
/** Pi asks for a compaction's summary without tools, in two requests when it cuts a turn in half. */
const SUMMARY = { text: 'what was said before', ...usage(700, 60) }
const says = (...counts) => ({ text: MARKER, ...usage(...counts) })
const known = (tokens, unknownRequests = 0) => ({ tokens, unknownRequests })
const reads = (sum) => sum.reads

/** The last request that lost cached input, and what the report says of it. */
function onlyLoss({ requests }) {
  const lost = requests.filter(({ cache }) => cache.state === 'lost')
  assert.equal(lost.length, 1, JSON.stringify(requests.map(({ cache }) => cache)))
  return lost[0].cache
}

/** Two turns with `change` between them, where the provider reads nothing back in the second. */
const lossAfter = (change, expected) => ({
  replies: [says(20, 5, 0, 900), says(30, 5, 0, 950)],
  async run({ chat, report }) {
    await chat.send('one')
    await change(chat)
    await chat.send('two')
    const { held, lost, explanation, alsoChanged } = onlyLoss(await report(2))
    assert.deepEqual(
      { held, lost, explanation, alsoChanged },
      { held: 900, lost: 900, ...expected }
    )
  }
})

const command = (chat, name) =>
  chat.send(`/${name}`, async () => (await chat.agentData(`status:${name}`))?.head)

const cases = [
  {
    title: 'names the time in the system prompt when nothing else changed',
    replies: [says(20, 5, 0, 900), says(30, 5, 0, 950)],
    async run({ chat, report }) {
      await command(chat, 'start-clock')
      await chat.send('one')
      await chat.send('two')
      const cache = onlyLoss(await report(2))
      assert.deepEqual([cache.explanation, cache.alsoChanged], ['system_time', []])
      assert.deepEqual([cache.held, cache.lost], [900, 900])
    }
  },
  {
    title: 'tells a reordered tool list from another set of tools',
    replies: [
      says(20, 5, 0, 900),
      { status: 400, message: MARKER },
      says(30, 5, 0, 950),
      says(40, 5, 0, 990)
    ],
    async run({ chat, report }) {
      await chat.send('one')
      const before = toolNames(chat)
      await command(chat, 'drop-read')
      await chat.send('two', over(chat, (await chat.turns()).length + 1))
      // Pi puts a tool that comes back at the end of its list.
      await command(chat, 'take-read-back')
      await chat.send('three')
      const after = toolNames(chat)
      assert.notDeepEqual(after, before, 'the provider got another order')
      assert.deepEqual(after.toSorted(), before.toSorted(), 'of the same tools')
      await command(chat, 'drop-read')
      await chat.send('four')
      const [fourth, third, failed] = (await report(4)).requests
      assert.equal(third.cache.explanation, 'tool_order')
      assert.equal(third.cache.held, 900, 'it is compared past the request that failed')
      assert.equal(failed.cache.state, 'unknown')
      assert.equal(fourth.cache.explanation, 'tools')
    }
  },
  {
    title: 'says unknown when the request began the same way and the provider missed',
    ...lossAfter(() => {}, { explanation: { unknown: 'same_start' }, alsoChanged: [] })
  },
  {
    title: 'keeps missing usage unknown, never zero, and still counts the requests',
    replies: [says(0, 0), says(0, 0)],
    async run({ chat, report }) {
      await chat.send('one')
      await chat.send('two')
      const { total, requests, cache } = await report(2)
      assert.equal(total.requests, 2)
      for (const kind of ['input', 'output', 'cacheRead', 'cacheWrite']) {
        assert.deepEqual(total.tokens[kind], known(null, 2))
      }
      assert.deepEqual(total.cacheReadRatio, { unknown: 'usage_not_reported' })
      assert.deepEqual([total.prices, total.unpriced], [[], { requests: 2, tokens: null }])
      assert.deepEqual(requests[0].cache, { state: 'unknown', reason: 'usage_not_reported' })
      assert.deepEqual([cache.losses, cache.unknown], [0, 1])
    }
  },
  {
    title: 'names changed pins, a compaction, and nothing when the cache was read',
    replies: [says(20, 5, 0, 900), says(30, 5, 0, 950), says(10, 5, 950, 40), says(50, 5, 0, 300)],
    options: { modules: ['run-summary', 'trajectory', 'pinned-context'], keepRecentTokens: 1 },
    async run({ chat, report }) {
      await chat.send('one')
      const pinned = await chat.change({
        kind: 'pin',
        id: 'rule',
        scope: 'chat',
        section: 'working',

        text: MARKER,
        required: true
      })
      assert.equal(pinned.ok, true, JSON.stringify(pinned))
      await chat.send('two')
      await chat.send('three')
      await command(chat, 'squeeze')
      await chat.send('four')
      const { requests, total } = await report(5)
      const answers = requests.filter(({ purpose }) => purpose === 'answer').toReversed()
      assert.equal(answers[1].cache.explanation, 'pins')
      assert.deepEqual(answers[2].cache, { state: 'kept', held: 950 })
      assert.equal(answers[3].cache.explanation, 'compaction')
      assert.deepEqual(answers[3].after, [{ kind: 'compaction', name: null, count: 1 }])
      assert.equal(requests.filter(({ purpose }) => purpose === 'compaction').length, 1)
      assert.deepEqual(
        total.tokens.input,
        known(20 + 900 + 30 + 950 + 10 + 950 + 40 + 2 * 700 + 50 + 300)
      )
    }
  },
  {
    title: 'adds a parent, its child and a model switch up to the ledger written by hand',
    // Every reply says its running totals twice, as it begins and as it ends.
    replies: [
      { toolCalls: [read()], ...usage(100, 20, 0, 1000) },
      says(50, 30, 1000, 200),
      says(1000, 100, 0, 2000)
    ],
    options: { model: PRICED },
    async run({ chat, person, service, report, asked }) {
      await chat.send('one')
      await command(chat, 'other-model')
      await chat.send('two')
      await report(3)
      await child(chat, person, service)
      const { total, byModel, byActor, requests, byTurn, childrenNotReported } = await report(4)
      assert.equal(asked(), 3, 'the model answered three requests')
      assert.ok(
        (await person.events()).some(({ type, revision }) => type === 'usage' && revision > 1),
        'some totals came more than once'
      )
      // Tokens: fresh + read + written. Pi: 1100 + 1250 + 3000. The child: 400.
      assert.equal(total.requests, 4)
      assert.deepEqual(total.tokens, {
        input: known(5750),
        output: known(160),
        cacheRead: known(1100),
        cacheWrite: known(3200),
        reasoning: total.tokens.reasoning
      })
      assert.equal(total.cacheReadRatio, 1100 / 5750)
      // Pi's prices: 100*3 + 20*15 + 1000*3.75 = 4350, and 50*3 + 30*15 + 1000*0.3 + 200*3.75 = 1650.
      // Quirky's list: 1000*3 + 100*15 + 2000*3.75 = 12000. The child was charged 777.
      const prices = total.prices.map(({ basis, micros, requests: count, currency }) => [
        basis.kind === 'charge' ? 'charge' : basis.table.name,
        micros,
        count,
        currency
      ])
      assert.deepEqual(prices, [
        ['pi-bolt', 6000, 2, 'USD'],
        ['quirky-claude-list', 12_000, 1, 'USD'],
        ['charge', 777, 1, 'USD']
      ])
      assert.deepEqual(total.unpriced, { requests: 0, tokens: null })
      // The child used the model that the chat had switched to.
      assert.deepEqual(
        byModel.map(({ model, spend }) => [model.id === LISTED_MODEL, spend.requests]),
        [
          [false, 2],
          [true, 2]
        ]
      )
      assert.deepEqual(
        byActor.map(({ actor, spend }) => [actor.kind, spend.tokens.input.tokens]),
        [
          ['main', 5350],
          ['child', 400]
        ]
      )
      assert.equal(byTurn.filter(({ turn }) => typeof turn === 'number').length, 3)
      assert.equal(childrenNotReported, 0)
      const switched = requests.find(({ cache }) => cache.state === 'lost')
      assert.equal(switched.cache.explanation, 'model')
      const [, second] = requests.toReversed()
      assert.deepEqual(second.after, [{ kind: 'tool', name: 'read', count: 1 }])
      assert.equal(second.inputGrowth, 150)
    }
  },
  {
    title: 'adds to a child only what its parent’s total says beyond the child’s own request',
    replies: [says(10, 5)],
    options: { model: PRICED },
    async run({ chat, person, service, report }) {
      await chat.send('one')
      await child(chat, person, service, { input: 900, output: 25, charged: '1000' })
      const { total, byActor, requests, childTotalsLeftOut } = await report(3)
      // Pi: 10 and 5. The child's own request: 400 and 10 for 777. Its parent: 900 and 25 for 1000.
      assert.deepEqual([total.tokens.input, total.tokens.output], [known(910), known(30)])
      assert.deepEqual(
        total.prices.map(({ basis, micros }) => [basis.kind, micros]),
        [
          ['estimate', 10 * 3 + 5 * 15],
          ['charge', 1000]
        ]
      )
      assert.deepEqual(
        byActor.map(({ actor, spend }) => [actor.kind, spend.tokens.input.tokens]),
        [
          ['main', 10],
          ['child', 900]
        ]
      )
      assert.deepEqual([requests[0].purpose, childTotalsLeftOut], ['child-rest', 0])
    }
  },
  {
    title:
      'keeps the tokens of a request that Pi was killed in as the least it used, without a price',
    replies: [{ ...says(1000, 1), stalls: true }],
    options: { model: PRICED },
    async run({ chat, person }) {
      const cost = () => person.cost(chat.host, chat)
      await chat.send('one', async () => (await cost()).total.tokens.input.tokens === 1000)
      process.kill(Number(chat.readAgentFile('pid')), 'SIGKILL')
      await eventually('the end of the turn', async () =>
        (await chat.turns()).every(({ state }) => state !== 'running')
      )
      const { total, requests } = await cost()
      assert.deepEqual([total.tokens.input, total.tokens.output], [known(1000, 1), known(1, 1)])
      assert.deepEqual([total.prices, total.unpriced], [[], { requests: 1, tokens: 1001 }])
      assert.equal(requests[0].isFinished, false)
      assert.deepEqual(requests[0].price, { unknown: 'request_in_progress' })
    }
  },
  {
    title: 'says that a child of Pi’s own reported nothing',
    replies: [{ toolCalls: [{ name: 'Agent', input: {} }], ...usage(10, 5) }, says(20, 5)],
    async run({ chat, report }) {
      await chat.send('one')
      const { childrenNotReported, total } = await report(2)
      assert.equal(childrenNotReported, 1)
      assert.equal(total.requests, 2)
    }
  },
  {
    title: 'counts a failed request and its retry apart, and compares past the failure',
    replies: [
      says(20, 5, 0, 900),
      { status: 529, errorType: 'overloaded_error' },
      says(30, 5, 900, 50)
    ],
    async run({ chat, report }) {
      await chat.send('one')
      await chat.send('two')
      const { requests, total } = await report(3)
      const [retry, failed] = requests
      assert.deepEqual([retry.retry, failed.retry], [true, false])
      assert.deepEqual(retry.cache, { state: 'kept', held: 900 })
      assert.deepEqual(failed.price, { unknown: 'usage_not_reported' })
      assert.deepEqual(total.tokens.input, known(20 + 900 + 30 + 900 + 50, 1))
    }
  },
  {
    title: 'estimates what a repeated read sent twice, and not what a change or compaction needed',
    replies: [
      { toolCalls: [read()] },
      { toolCalls: [read()] },
      { toolCalls: [read({ limit: 3 })] },
      {
        toolCalls: [{ name: 'write', input: { path: FILE, content: LINES.replace('1 ', 'one ') } }]
      },
      { toolCalls: [read()] },
      { text: MARKER },
      { toolCalls: [read()] },
      { text: MARKER }
    ],
    options: { keepRecentTokens: 1 },
    async run({ chat, report }) {
      await chat.send('one')
      await command(chat, 'squeeze')
      await chat.send('two')
      const { repeatedReads } = await report(9)
      const { avoidable, revised, afterCompaction, afterEviction, leftOut, recalled } =
        repeatedReads
      assert.equal(repeatedReads.compared, 5)
      assert.deepEqual(avoidable, { reads: 1, tokens: Math.ceil(LINES.length / 4), unknownSize: 0 })
      assert.deepEqual([revised, afterCompaction].map(reads), [1, 1])
      assert.deepEqual([afterEviction, leftOut, recalled].map(reads), [0, 0, 0])
    }
  },
  {
    title: 'follows an output that was left out to where it was read back',
    replies: [
      { toolCalls: [read()] },
      { toolCalls: [read()] },
      ({ body }) => ({
        toolCalls: [
          {
            name: 'quirky_recall_output',
            input: { operation: leftOutOperation(body), from: 1, to: 2 }
          }
        ]
      }),
      { text: MARKER }
    ],
    options: { modules: ['run-summary', 'trajectory', 'shorter-output'] },
    async run({ chat, report }) {
      await chat.send('one')
      const { repeatedReads } = await report(4)
      const { avoidable, leftOut, recalled } = repeatedReads
      assert.deepEqual([avoidable, leftOut, recalled].map(reads), [0, 1, 1])
      assert.ok(recalled.tokens > 0 && recalled.tokens < leftOut.tokens)
    }
  },
  {
    title: 'goes on after a restart, and erases what it kept with the grant',
    replies: [says(20, 5, 0, 900), says(30, 5, 0, 950)],
    async run({ chat, person, report, stored }) {
      await chat.send('one')
      await chat.stop()
      await chat.start()
      await chat.send('two')
      const cache = onlyLoss(await report(2))
      assert.deepEqual(cache.explanation, { unknown: 'conversation_not_compared' })
      const { contexts } = await person.page()
      const prints = Object.values(contexts).flatMap(({ request }) => request.segments)
      assert.ok(
        prints.length >= 4 && prints.every(({ fingerprint }) => stored().includes(fingerprint))
      )
      await person.erase()
      assert.ok(prints.every(({ fingerprint }) => !stored().includes(fingerprint)))
      assert.equal((await person.cost(chat.host, chat)).total.requests, 0)
    }
  },
  {
    title: 'says that a turn is only there in part when collection began while it was under way',
    replies: [
      says(20, 5),
      // Long enough for the chat to learn that its collection was replaced, and to ask for the new one.
      { toolCalls: [{ name: 'bash', input: { command: 'sleep 2' } }], ...usage(1000, 5) },
      says(30, 5),
      says(50, 5)
    ],
    async run({ chat, person, report }) {
      const parts = async () => (await person.cost(chat.host, chat)).turnsPartlyCollected
      await chat.send('one')
      assert.equal((await report(1)).turnsPartlyCollected, 0)
      await person.erase()
      await chat.send('two')
      await eventually('the end of the turn in Observe', async () => (await parts()) === 1)
      assert.equal((await report(1)).turnsPartlyCollected, 1, 'the first of its two is missing')
      await chat.send('three')
      assert.equal(
        (await report(2)).turnsPartlyCollected,
        1,
        'a turn that began afterwards is whole'
      )
    }
  }
]

const toolNames = (chat) =>
  chat
    .requests()
    .at(-1)
    .tools.map(({ name }) => name)

const leftOutOperation = (body) =>
  /quirky_recall_output with operation \\"([a-f0-9]{16})/.exec(JSON.stringify(body.messages))[1]

/** A child that an agent outside Quirky's own chats ran for this one, over the producers' way in.
 *  `told` is what the chat says that the child used in all. */
async function child(chat, person, service, told) {
  const record = { ...chat.record(), sessionId: 'child-session' }
  const caller = { record, holdsProof: true }
  const chatCaller = { record: chat.record(), holdsProof: true }
  const parent = await service.openCollection(chatCaller, TRAJECTORY_CAPABILITIES)
  const { collection, scope } = await service.openCollection(caller, TRAJECTORY_CAPABILITIES)
  const { host, session } = parent.scope
  const event = (sequence, fields) => ({
    version: 1,
    id: `child-${sequence}`,
    revision: 1,
    source: { id: 'child', epoch: 'one', sequence },
    observedAt: new Date().toISOString(),
    scope: {
      ...scope,
      objectiveRevision: null,
      run: 'child-run',
      attempt: 'child-attempt',
      branch: null,
      turn: 'child-turn'
    },
    actor: { kind: 'subagent', id: null },
    span: `child-${sequence}`,
    parentSpan: null,
    provenance: { producer: 'pi', producerVersion: '1.0.0', basis: 'observed' },
    snapshot: null,
    coverage: { status: 'complete', missing: [] },
    ...fields
  })
  const spent = (micros, output) => ({
    type: 'usage',
    span: 'child-request',
    inference: 'child-request',
    model: { provider: 'anthropic', id: LISTED_MODEL },
    retryOf: null,
    charge: 'new',
    tokens: { input: 400, output, cacheRead: 100, cacheWrite: 0, reasoning: 0 },
    cost: { currency: 'USD', micros, quality: 'reported' }
  })
  const events = [
    event(1, {
      type: 'launch',
      agent: 'pi',
      model: { unknown: 'reported_per_request' },
      origin: {
        kind: 'child',
        parent: { host, session, run: session, attempt: piSession(chat) },
        at: { unknown: 'not_reported' }
      }
    }),
    event(2, spent('500', 4)),
    event(2, { ...spent('777', 10), revision: 2 })
  ]
  assert.ok(events.every((one) => readTrajectoryEvent(one).status === 'read'))
  const receipts = await service.ingest(caller, collection, [...events, events[2]])
  assert.deepEqual(
    receipts.map(({ status }) => status),
    ['accepted', 'accepted', 'revised', 'duplicate']
  )
  if (told) {
    const { objectiveRevision, run, attempt, branch } = events[0].scope
    const within = {
      scope: {
        ...parent.scope,
        objectiveRevision,
        run: session,
        attempt: piSession(chat),
        branch,
        turn: null
      },
      source: { id: 'parent', epoch: 'one', sequence: 1 }
    }
    const reference = { host, session: scope.session, run, attempt }
    const { input, output, charged } = told
    const answers = await service.ingest(chatCaller, parent.collection, [
      event(3, { ...within, type: 'child', phase: 'started', child: reference, span: 'ran' }),
      event(4, {
        ...spent(charged, output),
        ...within,
        source: { ...within.source, sequence: 2 },
        span: 'told',
        parentSpan: 'ran',
        inference: 'told',
        tokens: { ...spent(charged, output).tokens, input }
      })
    ])
    assert.deepEqual(
      answers.map(({ status }) => status),
      ['accepted', 'accepted']
    )
  }
}

/** What Pi calls its own session, which a trace calls the attempt. */
function piSession(chat) {
  const files = readdirSync(path.join(chat.environment.PI_CODING_AGENT_DIR, 'sessions'), {
    recursive: true
  }).filter((file) => file.endsWith('.jsonl'))
  assert.equal(files.length, 1)
  return /([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/.exec(files[0])[1]
}

/** Adds a second model, from a provider whose list prices Quirky has. It is the same stand-in. */
function addListedModel(agentDir) {
  const file = path.join(agentDir, 'models.json')
  const { providers } = JSON.parse(readFileSync(file, 'utf8'))
  const [model] = providers.standin.models
  assert.equal(model.id, STANDIN_MODEL_ID)
  const { cost: _cost, ...listed } = { ...model, id: LISTED_MODEL }
  providers.anthropic = { ...providers.standin, models: [listed] }
  writeFileSync(file, JSON.stringify({ providers }))
}

async function runCase(host, program, folder, { replies, options, run }) {
  const directory = path.join(folder, 'observe')
  const service = await startObserve(host, directory)
  const left = [...replies]
  let asked = 0
  const chat = await openObservedChat(host, () => service, {
    command: program,
    userExtension: USER_EXTENSION,
    files: { [FILE]: LINES },
    ...options,
    reply(request) {
      asked += 1
      if (!request.body.tools?.length) {
        return SUMMARY
      }
      const reply = left.shift() ?? { status: 400, message: 'the script is over' }
      return typeof reply === 'function' ? reply(request) : reply
    }
  })
  try {
    addListedModel(chat.environment.PI_CODING_AGENT_DIR)
    const agent = chat.record().provider
    const person = personOf(service, agent)
    await person.enable()
    await chat.start()
    /** The chat's report once it has `count` finished requests. */
    const report = async (count) => {
      const complete = await eventually(`${count} finished requests in Observe`, async () => {
        const found = await person.cost(host, chat)
        const areFinished = found.requests.every(({ isFinished }) => isFinished)
        return found.total.requests >= count && areFinished && found
      })
      assert.equal(complete.total.requests, count)
      const kept = JSON.stringify([complete, await person.page()])
      for (const secret of [MARKER, chat.project, FILE, 'The time is']) {
        assert.ok(!kept.includes(secret), `Observe holds "${secret}"`)
      }
      return complete
    }
    await run({
      chat: { ...chat, host },
      person,
      service,
      report,
      asked: () => asked,
      note: (text) => console.log(`  ${text}`),
      stored: () =>
        readdirSync(directory)
          .map((file) => readFileSync(path.join(directory, file), 'latin1'))
          .join('')
    })
  } catch (error) {
    throw new Error([error.stack, ...chat.log].join('\n    '))
  } finally {
    await chat.close()
    service.stop()
  }
}

/** Runs every case on the real program with a stand-in model, one chat and one Observe each. */
async function runTraceCostChecks(program, only) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-trace-cost-'))
  let failures = 0
  try {
    const { piBoltVersion } = await readVersions(program)
    console.log(`Cost and cache reports of Pi-Bolt ${piBoltVersion}`)
    const host = await loadHost(folder)
    for (const [index, checked] of cases.entries()) {
      if (only && !checked.title.includes(only)) {
        continue
      }
      try {
        await runCase(host, program, path.join(folder, `case-${index}`), checked)
        console.log(`✓ ${checked.title}`)
      } catch (error) {
        failures += 1
        console.log(`✗ ${checked.title}\n    ${error.message}`)
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
  return failures === 0 ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [program, only] = process.argv.slice(2)
  if (!program) {
    console.error('Usage: run-trace-cost-checks.mjs <pi-bolt program> [part of a title]')
    process.exit(2)
  }
  process.exitCode = await runTraceCostChecks(path.resolve(program), only)
}
