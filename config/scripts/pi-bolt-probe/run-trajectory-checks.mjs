import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { trajectoryInputFingerprint } from '../../../src/packages/plugin-sdk/trajectory-fingerprint.js'
import { allModulesTraceCases } from './all-modules-cases.mjs'
import { buildExtension, eventually, loadHost, shippedExtension } from './harness-bridge-host.mjs'
import { startPiBoltRpc } from './pi-bolt-rpc.mjs'
import { readVersions, STANDIN_MODEL_ID } from './probe-run.mjs'
import {
  agent,
  assertSanitized,
  bash,
  endings,
  isEnd,
  MARKER,
  openGate,
  openTracedChat,
  over,
  TRACE_STATUS,
  unknownFields,
  WATCHED_EXTENSION
} from './trajectory-chat.mjs'
import { editAndRepeatCases } from './trajectory-edit-cases.mjs'
import { signalsLeftPartial, signalsWith } from './trajectory-signals.mjs'

const GAPS_DIR = path.join(import.meta.dirname, 'trajectory-gaps')
/** A call that drops the extension's connection, at once or `after` a signal. */
const cut = (after) => ({ name: 'cut_connection', input: after ? { after } : {} })
const isStarted = (type, name) => (event) =>
  event.type === type && event.phase === 'started' && event.name === name
const running = (chat, name) =>
  eventually(`${name} to run`, async () =>
    (await chat.rows()).some(({ body }) => body.kind === 'tool-call' && body.name === name)
  )

const cases = [
  ...editAndRepeatCases,
  {
    title: 'counts each failed, blocked and retried call once, by kind of error',
    replies: [
      {
        text: MARKER,
        toolCalls: [
          bash(`echo ${MARKER}`),
          bash('exit 3'),
          bash('echo "Command timed out after 30 seconds"; exit 1'),
          bash('sleep 5', { timeout: 1 }),
          { name: 'read', input: { path: `${MARKER}.txt` } },
          { name: 'read', input: {} },
          { name: `made-up-${MARKER}`, input: {} },
          bash(`forbidden ${MARKER}`),
          agent('never', 'refused')
        ],
        usage: {
          input_tokens: 100,
          output_tokens: 20,
          cache_read_input_tokens: 30,
          cache_creation_input_tokens: 7
        }
      },
      { status: 529, errorType: 'overloaded_error', message: MARKER },
      { text: MARKER, usage: { input_tokens: 5, output_tokens: 4 } }
    ],
    async run(chat) {
      await chat.start()
      await chat.send('work')
      await chat.settled(1)
      const events = await chat.events()
      const graph = await chat.graph()
      assert.deepEqual(chat.details.flatMap(({ errorClass }) => errorClass ?? []).toSorted(), [
        'blocked',
        'blocked',
        'invalid_input',
        'nonzero_exit',
        'nonzero_exit',
        'not_found',
        'timeout',
        'unknown_tool'
      ])
      assert.deepEqual(endings(graph, 'tool').toSorted(), [
        ...Array(7).fill('failure'),
        'success',
        'timeout'
      ])
      const ends = events.filter(isEnd('tool'))
      assert.equal(ends.length, 9)
      assert.equal(ends.filter(({ durationMs }) => typeof durationMs === 'number').length, 5)
      assert.ok(ends.find(({ outcome }) => outcome === 'timeout').durationMs >= 1000)
      assert.equal(events.filter(({ type }) => type === 'intervention').length, 2)
      assert.deepEqual(endings(graph, 'child'), [], 'a refused call has no child')
      const requests = events.filter(({ type }) => type === 'usage')
      assert.equal(requests.length, 3)
      assert.ok(requests.every(({ revision }) => revision > 1))
      const [first, failed, retried] = ['input', 'unknown', 'retry'].map((kind) =>
        requests.find(({ retryOf, tokens }) =>
          kind === 'retry'
            ? retryOf !== null
            : retryOf === null && (typeof tokens.input === 'number') === (kind === 'input')
        )
      )
      assert.deepEqual(
        [first.tokens.input, first.tokens.output, first.tokens.cacheRead, first.tokens.cacheWrite],
        [137, 20, 30, 7]
      )
      assert.equal(retried.retryOf, failed.inference)
      // The failed request ends Pi's run early; only the settlement ends the turn.
      const settlements = events.filter(({ type }) => type === 'settlement')
      assert.deepEqual(
        settlements.map(({ outcome }) => outcome),
        ['success']
      )
      assert.equal(new Set(events.map(({ scope }) => scope.turn)).size, 2, 'one turn, one launch')
      assert.equal(events.find(({ type }) => type === 'launch').origin.kind, 'new')
      const prints = chat.details.flatMap(({ input }) => input ?? [])
      assert.deepEqual([prints.length, new Set(prints).size], [9, 8], 'equal inputs share a print')
      assert.ok(settlements.every(({ coverage }) => coverage.status === 'complete'))
      await assertSanitized(chat)
    }
  },
  ...allModulesTraceCases,
  {
    title: 'keeps concurrent children apart and follows one that outlives its call',
    replies: [
      { toolCalls: [agent('a', 'completed'), agent('b', 'error'), agent('c', 'background')] },
      { text: MARKER },
      { text: MARKER }
    ],
    async run(chat) {
      await chat.start()
      await chat.send('delegate')
      await chat.settled(1)
      assert.equal((await chat.events()).filter(isEnd('child')).length, 2)
      chat.signal('finish-c')
      await chat.settled(2)
      const events = await chat.events()
      const graph = await chat.graph()
      assert.deepEqual(endings(graph, 'child').toSorted(), ['failure', 'success', 'success'])
      const children = events.filter(({ type, phase }) => type === 'child' && phase === 'started')
      const calls = new Set(events.filter(isEnd('tool')).map(({ span }) => span))
      assert.equal(new Set(children.map(({ parentSpan }) => parentSpan)).size, 3)
      assert.ok(children.every(({ parentSpan }) => calls.has(parentSpan)))
      assert.ok(children.every(({ child }) => child.unknown === 'child_session_not_reported'))
      const turns = new Set(events.filter(({ type }) => type === 'child').map((e) => e.scope.turn))
      assert.equal(turns.size, 1, 'a late ending stays with the turn that started the child')
      await assertSanitized(chat)
    }
  },
  {
    title: 'places what ends after a cancel in the turn that started it',
    replies: [
      { toolCalls: [agent('late', 'background')] },
      { text: MARKER },
      { toolCalls: [agent('later', 'background'), { name: 'stubborn', input: {} }, bash('true')] },
      { text: MARKER },
      { text: MARKER }
    ],
    async run(chat) {
      await chat.start()
      await chat.send('delegate')
      await chat.send('get stuck', () => running(chat, 'stubborn'))
      await chat.cancel()
      await eventually('the cancelled turn', over(chat, 2))
      await chat.settled(2)
      chat.signal('finish-late')
      await chat.settled(3)
      chat.signal('finish-later')
      await chat.settled(4)
      const events = await chat.events()
      const graph = await chat.graph()
      const settlements = events.filter(({ type }) => type === 'settlement')
      const [first, second] = settlements.map(({ scope }) => scope.turn)
      assert.deepEqual(
        settlements.map(({ outcome }) => outcome),
        ['success', 'cancellation', 'success', 'success']
      )
      const children = events.filter(isEnd('child'))
      assert.deepEqual(
        children.map(({ scope, outcome }) => [scope.turn, outcome]),
        [
          [first, 'success'],
          [second, 'success']
        ]
      )
      const [settled, ended] = [settlements[1].source, children[1].source]
      assert.equal(settled.epoch, ended.epoch)
      assert.ok(ended.sequence > settled.sequence, 'it ended after its turn was cancelled')
      const cancelled = events.filter((e) => isEnd('tool')(e) && e.scope.turn === second)
      assert.equal(cancelled.length, 3)
      assert.ok(cancelled.some(({ outcome }) => outcome === 'cancellation'))
      assert.equal(endings(graph, 'tool').filter((o) => typeof o !== 'string').length, 0)
      await assertSanitized(chat)
    }
  },
  {
    title: 'keeps a resumed session one attempt, starts another for its fork and resumes that',
    replies: Array.from({ length: 4 }, () => [
      { toolCalls: [bash('true')] },
      { text: MARKER }
    ]).flat(),
    async run(chat) {
      for (const [index, move] of [false, false, true, false].entries()) {
        if (move) {
          chat.moveTo('elsewhere')
        }
        await chat.start()
        await chat.send(`message ${index}`)
        await chat.settled(index + 1)
        await chat.stop()
      }
      const { attempts } = await chat.graph()
      assert.equal(attempts.length, 2)
      const fork = attempts.find(({ origin }) => origin.kind === 'fork')
      const original = attempts.find(({ origin }) => origin.kind === 'new')
      assert.equal(fork.origin.parent.attempt, original.attempt)
      assert.equal(fork.gaps.filter(({ reason }) => reason === 'missing_parent_attempt').length, 0)
      const count = (attempt, type) => attempt.nodes.filter((node) => node.type === type).length
      assert.deepEqual([count(original, 'tool'), count(fork, 'tool')], [2, 2])
      assert.deepEqual([count(original, 'usage'), count(fork, 'usage')], [4, 4])
      const launches = (await chat.events()).filter(({ type }) => type === 'launch')
      assert.deepEqual(
        launches.map(({ origin }) => origin.kind),
        ['new', 'resume', 'fork', 'resume']
      )
      await assertSanitized(chat)
    }
  },
  {
    title: 'records a compaction nobody waits for, one that fails and an automatic one',
    replies: [
      { text: `${MARKER} `.repeat(60) },
      { text: `${MARKER} `.repeat(60) },
      { text: `${MARKER} `.repeat(60), usage: { input_tokens: 199_000, output_tokens: 5 } }
    ],
    async run(chat) {
      const compactions = async () =>
        (await chat.events()).filter(({ type }) => type === 'compaction')
      const squeeze = (count) =>
        chat.command('/squeeze', async () => (await compactions()).length === count)
      const settings = JSON.parse(chat.readAgentFile('settings.json'))
      writeFileSync(
        chat.agentFile('settings.json'),
        JSON.stringify({ ...settings, compaction: { keepRecentTokens: 50 } })
      )
      await chat.start()
      await chat.send('one')
      await chat.send('two')
      await squeeze(1)
      await squeeze(2)
      await chat.send('three')
      await chat.settled(3)
      const [manual, failed, automatic] = await compactions()
      assert.deepEqual(
        [manual.outcome, manual.trigger, manual.scope.turn],
        ['success', 'manual', null]
      )
      assert.deepEqual([failed.outcome, failed.coverage.status], ['failure', 'partial'])
      assert.deepEqual([automatic.outcome, automatic.trigger], ['success', 'automatic'])
      assert.ok(automatic.tokensBefore > 199_000)
      const events = await chat.events()
      const last = events.findLast(({ type }) => type === 'settlement')
      assert.equal(automatic.scope.turn, last.scope.turn)
      const summary = events.find(({ parentSpan }) => parentSpan === manual.span)
      assert.ok(summary.type === 'usage' && summary.tokens.input > 0)
      await assertSanitized(chat)
    }
  },
  {
    title: 'keeps every event’s identity across a dropped connection, a lost answer and a reload',
    replies: [
      { toolCalls: [bash('true'), cut(), bash('true')] },
      { text: MARKER },
      { toolCalls: [bash('true')] },
      { text: MARKER },
      { toolCalls: [bash('true')] },
      { text: MARKER }
    ],
    async run(chat) {
      chat.signal('lose-an-answer')
      await chat.start()
      await chat.send('one')
      await chat.send('two')
      await chat.settled(2)
      await chat.reload()
      await chat.send('three')
      await chat.settled(3)
      const hellos = chat.frames().filter(({ type }) => type === 'hello').length
      assert.ok(hellos >= 3, 'the extension connected again')
      assert.ok(chat.connections() >= hellos, 'each connection was noticed')
      const repeated = chat.receipts.filter(({ status }) => status === 'duplicate').length
      assert.ok(repeated > 0, 'a batch was sent again')
      assert.deepEqual(endings(await chat.graph(), 'tool'), Array(5).fill('success'))
      const { missing, dropped } = await chat.memory.coverage()
      assert.deepEqual({ missing, dropped }, { missing: [], dropped: 0 })
      assert.equal(await chat.agentData(TRACE_STATUS), undefined, 'nothing lost, so nothing said')
      await assertSanitized(chat)
    }
  },
  {
    title: 'records nothing twice when each message arrives again',
    replies: [
      { toolCalls: [bash('true'), bash('exit 3')] },
      { text: MARKER },
      { toolCalls: [bash('true')] },
      { text: MARKER }
    ],
    async run(chat) {
      await chat.start()
      chat.signal('send-again')
      await chat.send('one')
      await chat.send('two')
      await chat.settled(2)
      await eventually('a batch to arrive again', () =>
        chat.receipts.some(({ status }) => status === 'duplicate')
      )
      assert.deepEqual(endings(await chat.graph(), 'tool').toSorted(), [
        'failure',
        'success',
        'success'
      ])
      const { missing, dropped } = await chat.memory.coverage()
      assert.deepEqual({ missing, dropped }, { missing: [], dropped: 0 })
      assert.equal(await chat.agentData(TRACE_STATUS), undefined, 'nothing lost, so nothing said')
    }
  },
  {
    timed: true,
    title: 'goes on at full speed past a stuck consumer, and counts what it had to drop',
    replies: [
      ...Array.from({ length: 3 }, () => [
        { toolCalls: Array.from({ length: 400 }, () => bash('true')) },
        { text: MARKER }
      ]).flat(),
      { text: MARKER }
    ],
    async run(chat, { note }) {
      const timed = async (text) => {
        const startedAt = performance.now()
        await chat.send(text)
        return Math.round(performance.now() - startedAt)
      }
      await chat.start()
      chat.trace.open = false
      const alone = await timed('hurry')
      let release
      Object.assign(chat.trace, {
        open: true,
        hold: new Promise((resolve) => (release = resolve))
      })
      // One reading can catch the machine in a slow second; a consumer that is waited for slows both.
      const stuck = Math.min(await timed('hurry again'), await timed('and once more'))
      note(`400 calls took ${alone} ms uncollected and ${stuck} ms with a consumer that hangs`)
      assert.ok(stuck < alone * 2 + 1000)
      assert.equal((await chat.events()).length, 0)
      release()
      chat.trace.hold = null
      await chat.settled(1)
      await chat.send('and again')
      await chat.settled(2)
      const shown = await eventually('the count of lost events', async () =>
        /^Activity trace: (\d+) events lost$/.exec((await chat.agentData(TRACE_STATUS))?.head ?? '')
      )
      const { missing } = await chat.memory.coverage()
      const holes = missing.reduce((sum, { from, to }) => sum + to - from + 1, 0)
      assert.ok(holes > 0)
      assert.equal(Number(shown[1]), holes)
      note(`${holes} facts were dropped and show as holes in the sequence`)
    }
  },
  {
    timed: true,
    title: 'ends an open call and child itself when Pi’s process goes away',
    replies: [
      { toolCalls: [agent('left', 'background'), agent('busy', 'watched'), cut('never')] },
      { text: MARKER }
    ],
    async run(chat) {
      await chat.start()
      await chat.send('get stuck', () => running(chat, 'cut_connection'))
      await chat.recorded('the started call', isStarted('tool', 'cut_connection'))
      await eventually('both children in the trace', async () => {
        const events = await chat.events()
        return events.filter(({ type }) => type === 'child').length === 2
      })
      await chat.stop()
      await chat.recorded('the children’s end', isEnd('child'))
      const children = (await chat.events()).filter(isEnd('child'))
      assert.equal(children.length, 2)
      for (const { outcome, source, recovery } of children) {
        assert.deepEqual([outcome, source.id], ['interruption', 'quirky-host'])
        assert.equal(recovery.interruption.cause, 'process_exited')
      }
      assert.equal(endings(await chat.graph(), 'tool').length, 3)
      assert.ok(endings(await chat.graph(), 'tool').every((outcome) => typeof outcome === 'string'))
      await assertSanitized(chat)
    }
  },
  {
    title: 'stops at once when collection is withdrawn, and keeps projects apart',
    replies: Array.from({ length: 3 }, () => [
      { toolCalls: [bash('true')] },
      { text: MARKER }
    ]).flat(),
    async run(chat) {
      await chat.start()
      await chat.send('one')
      await chat.settled(1)
      const [input] = chat.details.flatMap((detail) => detail.input ?? [])
      const kept = (await chat.events()).length
      chat.trace.open = false
      await chat.send('two')
      await eventually('the notice', async () =>
        /isn’t collecting/.test((await chat.agentData(TRACE_STATUS))?.head)
      )
      assert.equal((await chat.events()).length, kept)
      const sent = chat.frames().filter(({ name }) => name === 'capture').length
      Object.assign(chat.trace, {
        open: true,
        project: 'project-2',
        key: `other-${'x'.repeat(40)}`
      })
      await chat.stop()
      await chat.start()
      await chat.send('three')
      await chat.settled(1)
      assert.ok(chat.frames().filter(({ name }) => name === 'capture').length > sent)
      const inputs = chat.details.flatMap((detail) => detail.input ?? [])
      assert.equal(inputs.length, 2)
      assert.notEqual(inputs[1], input, 'the same call has another fingerprint elsewhere')
    }
  },
  {
    timed: true,
    title: 'counts a call and a child once when the module goes off and on while they run',
    replies: [
      { toolCalls: [agent('slow', 'background'), bash('sleep 2')] },
      { text: MARKER },
      { text: MARKER }
    ],
    async run(chat) {
      await chat.start()
      await chat.send('work', () => running(chat, 'bash'))
      await chat.recorded('the running call', isStarted('tool', 'bash'))
      await chat.recorded('the child', ({ type }) => type === 'child')
      await chat.turnModuleOffAndOn()
      assert.ok(!(await chat.events()).some((e) => isEnd('tool')(e) && e.name === 'bash'))
      await chat.settled(1)
      chat.signal('finish-slow')
      await chat.settled(2)
      const graph = await chat.graph()
      assert.deepEqual(endings(graph, 'tool'), ['success', 'success'])
      assert.deepEqual(endings(graph, 'child'), ['success'])
      const events = await chat.events()
      const ends = events.filter(({ phase }) => phase === 'ended')
      assert.ok(ends.every(({ source }) => source.id === 'pi-bolt-extension'))
      const [cut, whole] = events.filter(({ type }) => type === 'settlement')
      assert.deepEqual(
        [cut.coverage.missing, whole.coverage.missing],
        [['capture_started_late'], []]
      )
      await assertSanitized(chat)
    }
  },
  {
    timed: true,
    title:
      'counts a call and a child once when collection is withdrawn and allowed again while it runs',
    replies: [{ toolCalls: [agent('long', 'watched'), cut('allowed-again')] }, { text: MARKER }],
    async run(chat) {
      await chat.start()
      await chat.send('work', () => running(chat, 'cut_connection'))
      await chat.recorded('the child', ({ type }) => type === 'child')
      await chat.recorded('the other call', isStarted('tool', 'cut_connection'))
      chat.trace.open = false
      await eventually('the notice', async () =>
        /isn’t collecting/.test((await chat.agentData(TRACE_STATUS))?.head)
      )
      chat.trace.open = true
      await chat.answered(() => chat.signal('allowed-again'))
      assert.ok(!(await chat.events()).some(isEnd('tool')), 'both calls were still open')
      chat.signal('finish-long')
      await chat.settled(1)
      const graph = await chat.graph()
      assert.deepEqual(endings(graph, 'tool'), ['success', 'success'])
      assert.deepEqual(endings(graph, 'child'), ['success'])
      await assertSanitized(chat)
    }
  },
  {
    timed: true,
    title: 'starts a trace of its own when the key is replaced in a running chat',
    replies: Array.from({ length: 3 }, () => [
      { toolCalls: [bash('true')] },
      { text: MARKER }
    ]).flat(),
    async run(chat) {
      const [before, after] = [chat.trace.key, `other-${'x'.repeat(40)}`]
      const prints = () => chat.details.flatMap(({ input }) => input ?? [])
      const printed = (key) => trajectoryInputFingerprint(key, { command: 'true' })
      await chat.start()
      await chat.send('one')
      await chat.settled(1)
      assert.deepEqual(prints(), [printed(before)])
      const kept = (await chat.events()).length
      chat.trace.key = after
      await chat.send('two')
      await chat.send('three')
      await eventually('the last turn', async () =>
        (await chat.events()).some(
          ({ type, coverage }, index) =>
            index >= kept && type === 'settlement' && coverage.status === 'complete'
        )
      )
      const [, ...later] = prints()
      assert.ok(later.length > 0 && later.every((print) => print === printed(after)))
      const events = await chat.events()
      const [old, fresh] = [events.slice(0, kept), events.slice(kept)]
      assert.deepEqual(
        [old, fresh].map((trace) => trace.filter(({ type }) => type === 'launch').length),
        [1, 1]
      )
      const epochs = new Set(old.map(({ source }) => source.epoch))
      assert.ok(fresh.every(({ source }) => !epochs.has(source.epoch)))
      assert.equal(new Set(chat.frames().flatMap(({ params }) => params?.key ?? [])).size, 2)
    }
  },
  {
    title: 'keeps the branches of a conversation apart',
    replies: Array.from({ length: 3 }, () => [
      { toolCalls: [bash('true')] },
      { text: MARKER }
    ]).flat(),
    async run(chat) {
      await chat.start()
      await chat.send('one')
      await chat.send('two')
      await chat.backToFirstReply()
      await chat.send('another two')
      await chat.settled(3)
      const events = await chat.events()
      const branches = events
        .filter(({ type }) => type === 'settlement')
        .map(({ scope }) => scope.branch)
      assert.deepEqual(branches.slice(0, 2), ['main', 'main'])
      assert.match(branches[2], /^[A-Za-z0-9]/)
      assert.notEqual(branches[2], 'main')
      const turns = new Map(events.map(({ scope }) => [scope.turn, new Set()]))
      for (const { type, scope } of events) {
        if (type !== 'launch') {
          turns.get(scope.turn).add(scope.branch)
        }
      }
      assert.ok(
        [...turns.values()].every(({ size }) => size <= 1),
        'a turn is on one branch'
      )
      assert.deepEqual(endings(await chat.graph(), 'tool'), Array(3).fill('success'))
      await assertSanitized(chat)
    }
  },
  {
    title: 'leaves the chat as it is without the module',
    compare: true,
    replies: [{ toolCalls: [bash('exit 3'), bash('true')] }, { text: MARKER }]
  },
  {
    title: 'does nothing for a Pi session that Quirky didn’t start',
    replies: Array.from({ length: 3 }, () => [
      {
        // The same IDs each time, or the conversations would differ by them.
        toolCalls: [
          { ...bash('exit 3'), id: 'toolu_first' },
          { ...bash('true'), id: 'toolu_second' }
        ]
      },
      { text: MARKER }
    ]).flat(),
    async run(chat, { command, folder, host }) {
      const talk = async (name, source) => {
        const extension = path.join(folder, `${name}.mjs`)
        const before = chat.requests().length
        if (source) {
          writeFileSync(extension, source)
        }
        const sessionDir = path.join(folder, `${name}-sessions`)
        mkdirSync(sessionDir)
        const session = await talkToUnrelatedPi(
          { command, cwd: chat.project, env: chat.environment, sessionDir },
          source ? extension : null
        )
        return { ...session, requests: chat.requests().slice(before) }
      }
      const without = await talk('without')
      const shipped = await talk('shipped', await shippedExtension(host))
      assert.equal(without.requests.length, 2)
      assert.equal(without.messages.filter(({ role }) => role === 'toolResult').length, 2)
      assert.deepEqual(shipped, without)
      assert.equal(chat.loads(), 0)
      const watched = await talk('watched', await buildExtension(WATCHED_EXTENSION))
      assert.equal(chat.loads(), 1, 'the extension was loaded')
      assert.deepEqual(watched.messages, without.messages)
      assert.deepEqual(watched.statuses, [])
      assert.deepEqual([chat.connections(), chat.frames()], [0, []])
      assert.ok(chat.ownFilesUnchanged())
    }
  }
]

/** What a person's own Pi says, does and shows in one prompt, without what differs each time. */
async function talkToUnrelatedPi(where, extensionPath) {
  const pi = startPiBoltRpc({
    ...where,
    extensionPath,
    args: ['--provider', 'standin', '--model', STANDIN_MODEL_ID]
  })
  try {
    const { events } = await pi.prompt('work', { timeoutMs: 20_000 })
    const { messages } = await pi.request({ type: 'get_messages' })
    return {
      messages: messages.map(({ role, content, isError }) => ({ role, content, isError })),
      statuses: pi.events.filter(({ method }) => method === 'setStatus'),
      events: events.map(({ type }) => type).filter((type) => !type.endsWith('_update'))
    }
  } finally {
    await pi.stop()
  }
}

/** The host as it ships: its gate is closed, and nothing here opens it. */
async function checkClosedGate(host, command) {
  const chat = await openTracedChat(host, {
    command,
    replies: [
      { toolCalls: [bash(`echo ${MARKER}`), bash('exit 3')] },
      { text: MARKER },
      { text: MARKER }
    ]
  })
  try {
    chat.trace.open = true
    await chat.start()
    await chat.send('work')
    await chat.send('more work')
    const status = await eventually('the notice', () => chat.agentData(TRACE_STATUS))
    assert.equal(status.head, 'Activity trace: Quirky isn’t collecting')
    const said = chat.frames().filter(({ module }) => module === 'trajectory')
    assert.ok(said.length > 0, 'the module was on')
    assert.deepEqual([...new Set(said.map(({ name }) => name))], ['collection'])
    assert.ok(said.every(({ params }) => JSON.stringify(params) === '{}'))
    assert.equal(chat.receipts.length + chat.details.length, 0)
    assert.equal(chat.storedEvents().length, 2, 'only the run summary reports')
  } finally {
    await chat.close()
  }
}

/** The same conversation with the module on and off must leave the same rows. */
async function checkUnchangedChat(host, command, replies) {
  const conversations = []
  for (const modules of [['run-summary', 'trajectory'], ['run-summary']]) {
    const chat = await openTracedChat(host, { command, replies, modules })
    try {
      await chat.start()
      await chat.send('work')
      const heard = chat.frames().some(({ module }) => module === 'trajectory')
      assert.equal(heard, modules.includes('trajectory'))
      assert.equal((await chat.events()).length > 0, modules.includes('trajectory'))
      conversations.push(
        (await chat.rows()).flatMap(({ body }) =>
          body.kind === 'message'
            ? [[body.role, body.blocks]]
            : body.kind === 'tool-call'
              ? [[body.name, body.input, body.state]]
              : []
        )
      )
    } finally {
      await chat.close()
    }
  }
  assert.ok(conversations[0].length >= 3)
  assert.deepEqual(conversations[0], conversations[1])
}

/** Runs every case on the real program with a stand-in model, one chat each. */
async function runTrajectoryChecks(command, { write, only }, print = console.log) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-trajectory-'))
  const captured = []
  let failures = 0
  const check = async (title, run, log = () => []) => {
    if (only && !title.includes(only)) {
      return
    }
    try {
      await run()
      print(`✓ ${title}`)
    } catch (error) {
      failures += 1
      print(`✗ ${title}\n    ${[error.stack, ...(await log())].join('\n    ')}`)
    }
  }
  const hostIn = (name, plugins) => {
    mkdirSync(path.join(folder, name))
    return loadHost(path.join(folder, name), plugins)
  }
  try {
    const shipped = await hostIn('shipped')
    await check('writes no trace at all while the shipped gate is closed', () =>
      checkClosedGate(shipped, command)
    )
    const host = await hostIn('answered', [openGate])
    for (const { title, replies, files, run, compare, timed, chat: options } of cases) {
      if (compare) {
        await check(title, () => checkUnchangedChat(host, command, replies))
        continue
      }
      if (only && !title.includes(only)) {
        continue
      }
      const chat = await openTracedChat(host, { command, replies, files, ...options?.() })
      try {
        const note = (text) => print(`  ${text}`)
        await check(
          title,
          () => run(chat, { command, folder, host, note }),
          () => chat.log
        )
        // What these leave open depends on the moment, not on the build.
        captured.push(...(timed ? [] : await chat.events()))
      } finally {
        await chat.close()
      }
    }
    if (!only) {
      const { piBoltVersion, platform } = await readVersions(command)
      const file = path.join(GAPS_DIR, `${piBoltVersion}-${platform}.json`)
      const unknown = unknownFields(captured)
      const gaps = `${JSON.stringify({ piBoltVersion, platform, unknown }, null, 2)}\n`
      if (write) {
        mkdirSync(GAPS_DIR, { recursive: true })
        writeFileSync(file, gaps)
      }
      await check(`leaves unknown on ${piBoltVersion} only what its record says`, async () => {
        assert.equal(gaps, readFileSync(file, 'utf8'))
      })
      await check(`lists as partial on ${piBoltVersion} exactly what it leaves unknown`, () => {
        assert.deepEqual(signalsWith(piBoltVersion, 'partial'), signalsLeftPartial(unknown))
      })
    }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
  return failures === 0 ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, option, only] = process.argv.slice(2)
  if (!command || (option && option !== '--write-gaps' && option !== '--only')) {
    console.error(
      'Usage: run-trajectory-checks.mjs <pi-bolt program> [--write-gaps | --only <part of a title>]'
    )
    process.exit(2)
  }
  process.exitCode = await runTrajectoryChecks(path.resolve(command), {
    write: option === '--write-gaps',
    only: option === '--only' ? only : undefined
  })
}
