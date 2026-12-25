import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { fetchTrajectdb } from '../trajectdb-release.mjs'
import { eventually, loadHost } from './harness-bridge-host.mjs'
import { openObservedChat, personOf, startObserve } from './observed-chat.mjs'
import { readVersions } from './probe-run.mjs'
import { startTrajectdb, valueOf } from './trajectdb-behind-faults.mjs'
import { bash, MARKER, USER_EXTENSION } from './trajectory-chat.mjs'

const STORE = 'trajectdb'
/** Starts the name of every folder a probe chat works in. */
const CHAT_FOLDER = 'quirky-bridge-'
const EXPORTED = "attributes->'service.name' = 'quirky-observe'"
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** Longer than Quirky takes to ask again for a TrajectDB that it lost. */
const ASKED_WAIT_S = 8
/** Until then an erase also waits for what the host process before this one may have sent. */
const NEW_HOST_MS = 15_000
/** Fails the first time and works the second, so the same call is a failure and its retry. */
const FLAKY = bash(`echo ${MARKER}; test -e ran-once || { touch ran-once; exit 3; }`)
const PRICED = { cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } }

/** What the stand-in answers, and so what the store must say happened. */
const SOURCE = [
  {
    toolCalls: [FLAKY],
    usage: {
      input_tokens: 100,
      output_tokens: 20,
      cache_read_input_tokens: 30,
      cache_creation_input_tokens: 7
    }
  },
  {
    toolCalls: [FLAKY],
    usage: { input_tokens: 5, output_tokens: 4, cache_read_input_tokens: 130 }
  },
  { text: MARKER, usage: { input_tokens: 8, output_tokens: 6, cache_read_input_tokens: 135 } }
]
// Enough to pass the smallest history that a grant can set, a megabyte.
const FULL_TURNS = 8
const CALLS_IN_TURN = 100
const twoCalls = () => [{ toolCalls: [bash('exit 3'), bash('true')] }, { text: MARKER }]

const total = (rows, name) => rows.reduce((sum, row) => sum + row[name], 0)
const attribute = (row, name) => row.attributes[name]
const byKind = (rows, kind) => rows.filter((row) => row.kind === kind)

/** One host with its Observe, its own TrajectDB and a chat, all on folders of their own. */
async function openCase({ host, command, program, folder }, { replies, maxSpans, limits, model }) {
  const storeFolder = path.join(folder, 'trajectory-store')
  const dataFolder = path.join(storeFolder, 'trajectdb')
  mkdirSync(dataFolder, { recursive: true })
  await host.ensureApiKey(dataFolder)
  const database = await startTrajectdb(program, dataFolder, host.apiKeyFile(dataFolder))
  await database.up()
  // Moved forward by a check instead of waiting for a retry.
  let ahead = 0
  let owner = null
  let service = null
  const startHost = async () => {
    owner = host.createTrajectoryStoreOwner(storeFolder)
    service = await startObserve(host, path.join(folder, 'observe'), {
      stores: [host.trajectdbTraceExport(() => owner, maxSpans ? { maxSpans } : {})],
      now: () => Date.now() + ahead
    })
  }
  const stopHost = async () => {
    service.stop()
    await service.settled()
    await owner.close()
  }
  const startedAt = Date.now()
  await startHost()
  await owner.configure({
    engine: 'trajectdb',
    port: database.port,
    program: null,
    dataFolder: null
  })
  await owner.check()
  const left = [...replies]
  const chat = await openObservedChat(host, () => service, {
    command,
    model,
    userExtension: USER_EXTENSION,
    reply: () => left.shift() ?? { text: MARKER }
  })
  const agent = chat.record().provider
  const person = new Proxy({}, { get: (_, name) => personOf(service, agent)[name] })
  const granted = await person.enable({ exportTo: [STORE], limits })
  await chat.start()
  const exported = async () => (await person.status()).exports.find(({ store }) => store === STORE)
  const rows = (where = '') =>
    database.query(`SELECT * FROM spans WHERE ${EXPORTED}${where} ORDER BY start_ns`)
  return {
    chat,
    person,
    database,
    startedAt,
    collection: granted.collections[0].id,
    exported,
    rows,
    owner: () => owner,
    script: (...more) => left.push(...more),
    advance: (ms) => (ahead += ms),
    async restartHost() {
      await stopHost()
      await startHost()
    },
    stopHost,
    startHost,
    /** Everything Observe kept is in the store, and no call is out anymore. */
    async delivered() {
      await eventually('the export to finish', async () => {
        const { waiting, lastFailure } = await exported()
        return waiting === 0 && lastFailure === null
      })
      await service.settled()
    },
    async close() {
      await chat.close()
      await stopHost().catch(() => {})
      await database.down()
    }
  }
}

/** A row for each call of the chat, whatever happened on the way. */
async function assertOneResultPerCall({ chat, rows }) {
  const calls = (await chat.rows()).filter(({ body }) => body.kind === 'tool-call')
  const tools = byKind(await rows(), 'TOOL')
  assert.equal(
    new Set(tools.map((row) => attribute(row, 'gen_ai.tool.call.id'))).size,
    tools.length
  )
  assert.equal(tools.length, calls.length)
  assert.ok(tools.every((row) => typeof attribute(row, 'quirky.outcome') === 'string'))
  assert.deepEqual(
    tools.map(({ status }) => status).toSorted(),
    calls.map(({ body }) => (body.state === 'completed' ? 'OK' : 'ERROR')).toSorted()
  )
}

/** The spans of one export that a later one sent again unchanged. */
function sentAgain(exports) {
  const seen = new Set()
  const again = []
  for (const { spans, written } of exports) {
    const names = (list) => list.map((span) => `${span.spanId}.${valueOf(span, '_version')}`)
    again.push(...names(spans).filter((name) => seen.has(name)))
    names(written).forEach((name) => seen.add(name))
  }
  return again
}

const cases = [
  {
    title: 'finds a failed command, its retry and their parent, with the source’s usage and order',
    replies: [...SOURCE, { text: MARKER }],
    model: PRICED,
    async run({ chat, collection, delivered, person, database, rows }, { note }) {
      await chat.send('work')
      await chat.stop()
      await delivered()
      // The questions a person would ask the database itself.
      const own = `${EXPORTED} AND attributes->'quirky.collection' = '${collection}'`
      const [failed] = await database.query(
        `SELECT * FROM spans WHERE ${own} AND tool_name = 'bash' AND status = 'ERROR'`
      )
      const [retry] = await database.query(
        `SELECT * FROM spans WHERE ${own} AND tool_name = 'bash' AND status = 'OK'`
      )
      assert.equal(attribute(failed, 'quirky.outcome'), 'failure')
      assert.equal(attribute(retry, 'quirky.retry_of'), failed.span_id)
      assert.deepEqual(
        attribute(retry, 'otel.links').map(({ span_id, trace_id, attributes }) => [
          trace_id,
          span_id,
          attributes['quirky.link']
        ]),
        [[failed.trace_id, failed.span_id, 'retry']]
      )
      const [parent] = await database.query(
        `SELECT * FROM spans WHERE ${own} AND span_id = '${failed.parent_span_id}'`
      )
      const [root] = await database.query(
        `SELECT * FROM spans WHERE ${own} AND span_id = '${parent.parent_span_id}'`
      )
      assert.deepEqual([parent.kind, parent.input_tokens], ['LLM', 137])
      assert.deepEqual(
        [root.kind, root.name, root.parent_span_id],
        ['AGENT', 'invoke_agent pi-bolt', null]
      )

      const all = await rows()
      assert.deepEqual(
        all.map(({ kind, name }) => (kind === 'CHAIN' ? name : kind)),
        ['AGENT', 'LLM', 'TOOL', 'LLM', 'TOOL', 'LLM', 'settlement'],
        'the source’s order'
      )
      const models = byKind(all, 'LLM')
      const used = SOURCE.map(({ usage }) => usage)
      const cached = ({
        cache_read_input_tokens: read = 0,
        cache_creation_input_tokens: made = 0
      }) => read + made
      assert.deepEqual(
        models.map((row) => [
          row.input_tokens,
          row.output_tokens,
          row.cache_read_tokens,
          row.cache_write_tokens
        ]),
        used.map((usage) => [
          usage.input_tokens + cached(usage),
          usage.output_tokens,
          usage.cache_read_input_tokens,
          usage.cache_creation_input_tokens ?? 0
        ])
      )
      const events = await person.events()
      const micros = events.flatMap(({ cost }) => (cost?.micros ? [Number(cost.micros)] : []))
      assert.equal(micros.length, 3)
      const paid = micros.reduce((sum, value) => sum + value, 0)
      assert.ok(Math.abs(total(all, 'cost_usd') * 1_000_000 - paid) < 1, 'the cost is counted once')
      assert.equal(new Set(all.map(({ trace_id }) => trace_id)).size, 1)
      assert.ok(
        all.every((row) => row.agent_name === 'pi-bolt' && row.conversation_id && row.project_id)
      )
      for (const name of ['quirky.branch', 'quirky.sequence', 'quirky.coverage']) {
        assert.ok(
          all.every((row) => name in row.attributes || `${name}.unknown` in row.attributes),
          name
        )
      }
      assert.ok(all.every((row) => attribute(row, 'quirky.snapshot.unknown') === 'not_captured'))
      const text = JSON.stringify(all)
      for (const secret of [MARKER, chat.sessionId, 'ran-once', CHAT_FOLDER]) {
        assert.equal(text.includes(secret), false, secret)
      }
      note(`${events.length} events became ${all.length} spans`)

      // A fork is an attempt of its own that names the one it left.
      chat.moveTo('elsewhere')
      await chat.start()
      await chat.send('more')
      await delivered()
      const forked = (await rows()).find((row) => attribute(row, 'quirky.origin') === 'fork')
      assert.notEqual(forked.trace_id, root.trace_id)
      const [origin] = attribute(forked, 'otel.links')
      assert.deepEqual([origin.trace_id, origin.span_id], [root.trace_id, root.span_id])
    }
  },
  {
    title: 'keeps blocked, cancelled and unreported work apart from failures and zeros',
    replies: [
      { status: 529, errorType: 'overloaded_error', message: MARKER },
      { toolCalls: [bash(`forbidden ${MARKER}`)] },
      { toolCalls: [bash('sleep 20')] }
    ],
    async run({ chat, delivered, person, rows }) {
      await chat.send('work', async () =>
        (await chat.rows()).some(
          ({ body }) => body.kind === 'tool-call' && /sleep/.test(JSON.stringify(body.input))
        )
      )
      await chat.cancel()
      await eventually('the end of the turn', async () =>
        (await chat.turns()).every(({ state }) => state !== 'running')
      )
      await eventually('the settlement', async () =>
        (await rows()).some(({ name }) => name === 'settlement')
      )
      await delivered()
      const all = await rows()
      const [blocked, cut] = byKind(all, 'TOOL')
      assert.deepEqual([blocked.status, attribute(blocked, 'quirky.executed')], ['ERROR', 'no'])
      const denied = all.find(({ name }) => name === 'intervention')
      assert.deepEqual(
        [denied.parent_span_id, attribute(denied, 'quirky.intervention')],
        [blocked.span_id, 'deny']
      )
      // Pi calls the command interrupted and its turn cancelled. The store repeats what it was told.
      const told = (await person.events()).filter(
        ({ type, phase }) => type === 'tool' && phase === 'ended'
      )
      const [, interrupted] = told.map(({ outcome }) => outcome)
      assert.ok(['interruption', 'cancellation'].includes(interrupted), interrupted)
      assert.deepEqual(
        [cut.status, attribute(cut, 'quirky.outcome'), 'quirky.executed' in cut.attributes],
        ['ERROR', interrupted, false]
      )
      const [failed, retried] = byKind(all, 'LLM')
      assert.equal(attribute(failed, 'gen_ai.usage.input_tokens.unknown'), 'not_reported')
      assert.equal('gen_ai.usage.input_tokens' in failed.attributes, false)
      assert.equal(attribute(retried, 'quirky.retry_of'), failed.span_id)
      assert.equal(attribute(byKind(all, 'AGENT')[0], 'quirky.outcome'), 'cancellation')
    }
  },
  {
    title: 'waits as long as an overloaded store asks, and the chat doesn’t',
    replies: twoCalls(),
    async run(opened, { note }) {
      const { chat, database, delivered, exported, owner } = opened
      database.faults.push(({ answer }) => answer(429, {}, { 'retry-after': `${ASKED_WAIT_S}` }))
      const from = Date.now()
      await chat.send('work')
      const took = Date.now() - from
      assert.ok(took < 2000, 'the turn ended before the store took anything')
      await eventually('the refusal', async () => (await exported()).lastFailure === 'busy')
      assert.ok((await exported()).waiting > 0)
      assert.equal((await owner().status()).state, 'ready', 'a busy store is not a broken one')
      await delivered()
      const [refused, second] = database.exports
      const gap = second.at - refused.at
      assert.ok(gap >= ASKED_WAIT_S * 1000 - 100, `asked again after ${gap} ms`)
      await assertOneResultPerCall(opened)
      note(`the turn took ${took} ms, the store was left alone for ${gap} ms`)
    }
  },
  {
    title: 'keeps its own waits while the store fails on every export but still answers a probe',
    replies: twoCalls(),
    async run(opened, { note }) {
      const { chat, database, delivered, exported, advance, owner } = opened
      let isBroken = true
      const breakExports = async ({ forward, answer }) => {
        database.faults.push(breakExports)
        const reply = isBroken ? { status: 500, body: {} } : await forward()
        answer(reply.status, reply.body)
      }
      database.faults.push(breakExports)
      await chat.send('work')
      await chat.stop()
      await eventually('the failure', async () => (await exported()).lastFailure === 'failed')
      const seen = []
      await eventually('a reconnect', async () => {
        const { state } = await owner().status()
        if (state !== seen.at(-1)) {
          seen.push(state)
        }
        return seen.includes('degraded') && seen.at(-1) === 'ready'
      })
      await delay(1000)
      const { unsent, retryAt, waiting } = await exported()
      assert.equal(database.exports.length, 1, 'a reconnect is no reason to ask again')
      assert.ok(Date.parse(retryAt) > Date.now())
      assert.equal(unsent, 0)
      assert.ok(waiting >= 6)
      isBroken = false
      advance(MINUTE)
      await chat.start()
      await chat.send('go on')
      await delivered()
      assert.equal((await exported()).unsent, 0)
      await assertOneResultPerCall(opened)
      note(`${waiting} events waited through a reconnect, and none was given up`)
    }
  },
  {
    title: 'sends no accepted span again after a partial success, and counts the refused one',
    replies: [...twoCalls(), { toolCalls: [bash('true')] }, { text: MARKER }],
    async run({ chat, database, delivered, exported, rows }) {
      let refused = null
      const refuseOneCall = async ({ spans, forward, answer }) => {
        refused = spans.find(
          (span) => span.name.startsWith('execute_tool') && span.status.code !== 0
        )
        if (!refused) {
          database.faults.unshift(refuseOneCall)
        }
        const kept = spans.filter((span) => span !== refused)
        await forward(kept)
        answer(200, {
          partialSuccess: refused ? { rejectedSpans: '1', errorMessage: 'refused' } : {}
        })
      }
      database.faults.push(refuseOneCall)
      await chat.send('work')
      await delivered()
      await chat.send('go on')
      await delivered()
      assert.ok(refused)
      assert.deepEqual(sentAgain(database.exports), [])
      const attempts = database.exports.flatMap(({ spans }) => spans)
      const same = attempts.filter(
        (span) =>
          span.spanId === refused.spanId &&
          valueOf(span, '_version') === valueOf(refused, '_version')
      )
      assert.equal(same.length, 1, 'the refused span was sent once')
      assert.equal((await exported()).refused, 1)
      const tools = byKind(await rows(), 'TOOL')
      assert.equal(new Set(tools.map(({ span_id }) => span_id)).size, tools.length)
      const whole = tools.filter(({ span_id }) => span_id !== refused.spanId)
      assert.equal(whole.length, 2)
      assert.ok(whole.every((row) => attribute(row, 'quirky.outcome')))
    }
  },
  {
    title: 'drops only the span that the store calls malformed',
    replies: twoCalls(),
    async run({ chat, database, delivered, exported, rows }) {
      let poison = null
      const refusePoison = async ({ spans, forward, answer }) => {
        poison ??= spans.find(({ name }) => name === 'chat' || name.startsWith('chat '))?.spanId
        database.faults.push(refusePoison)
        if (spans.some(({ spanId }) => spanId === poison)) {
          answer(400, { error: 'malformed' })
          return
        }
        const reply = await forward()
        answer(reply.status, reply.body)
      }
      database.faults.push(refusePoison)
      await chat.send('work')
      await delivered()
      assert.ok((await exported()).refused >= 1)
      const all = await rows()
      assert.ok(all.every(({ span_id }) => span_id !== poison))
      assert.equal(byKind(all, 'TOOL').length, 2)
      assert.equal(byKind(all, 'LLM').length, 1)
    }
  },
  {
    title: 'asks by span ID after a write that was kept without an answer',
    replies: twoCalls(),
    async run(opened, { note }) {
      const { chat, database, delivered, exported, advance, rows } = opened
      database.faults.push(({ forward }) => forward())
      const from = Date.now()
      await chat.send('work')
      assert.ok(Date.now() - from < 4000, 'the turn didn’t wait for the answer')
      await eventually('the timeout', async () => (await exported()).lastFailure === 'timeout')
      const kept = await rows()
      assert.ok(kept.length > 0, 'the store had committed the write')
      advance(MINUTE)
      await chat.send('go on')
      await delivered()
      assert.deepEqual(sentAgain(database.exports), [])
      await assertOneResultPerCall(opened)
      note(`${kept.length} spans were kept without an answer, and none was sent again`)
    }
  },
  {
    title: 'sends after a restart what was collected while the store was away',
    replies: twoCalls(),
    async run(opened) {
      const { chat, database, delivered, exported, restartHost, owner, rows } = opened
      await database.down()
      await chat.send('work')
      await chat.stop()
      await eventually('the failure', async () => (await exported()).lastFailure === 'offline')
      const { waiting, delivered: none } = await exported()
      assert.ok(waiting >= 6)
      assert.equal(none, 0)
      await restartHost()
      assert.equal((await exported()).waiting, waiting, 'the queue is the history on disk')
      await database.up()
      await owner().check()
      await delivered()
      assert.equal((await exported()).delivered, waiting)
      await assertOneResultPerCall(opened)
      await restartHost()
      await delivered()
      assert.equal(database.exports.length, 1, 'a second restart sends nothing again')
      assert.equal((await rows()).length, database.exports[0].spans.length)
    }
  },
  {
    title: 'goes on as soon as a store is back that stopped in the middle of an export',
    replies: twoCalls(),
    async run(opened, { note }) {
      const { chat, database, delivered, exported, owner } = opened
      const isOut = Promise.withResolvers()
      database.faults.push(isOut.resolve)
      await chat.send('work')
      await isOut.promise
      await database.down()
      await eventually('the failure', async () => (await exported()).lastFailure === 'failed')
      const { retryAt } = await exported()
      await database.up()
      await owner().check()
      await delivered()
      const early = Date.parse(retryAt) - Date.now()
      assert.ok(early > 0, 'it didn’t wait as after another failure')
      assert.equal((await exported()).unsent, 0)
      await assertOneResultPerCall(opened)
      note(`everything was sent ${early} ms before the next retry was due`)
    }
  },
  {
    title: 'drops the oldest past the queue’s limit, counts them, and never slows the chat',
    replies: Array.from({ length: FULL_TURNS }, () => [
      { toolCalls: Array.from({ length: CALLS_IN_TURN }, (_, index) => bash(`true ${index}`)) },
      { text: MARKER }
    ]).flat(),
    limits: { maxBytes: 1024 * 1024 },
    async run({ chat, database, delivered, exported, owner, person, rows }, { note }) {
      const timed = async () => {
        const from = Date.now()
        await chat.send('work')
        return Date.now() - from
      }
      const connected = await timed()
      await delivered()
      const before = await exported()
      const [begun] = byKind(await rows(), 'AGENT')
      assert.equal(attribute(begun, 'quirky.origin'), 'new')
      await database.down()
      const offline = []
      while (offline.length < FULL_TURNS - 1) {
        offline.push(await timed())
      }
      await chat.stop()
      assert.ok(Math.max(...offline) < connected * 2 + 1000, 'a full queue doesn’t slow a turn')
      assert.ok((await chat.turns()).every(({ state }) => state === 'completed'))
      // What the last turn still had to report comes in after its answer.
      let full = await person.status()
      await eventually('the last events', async () => {
        const seen = JSON.stringify([full.stored, full.lost])
        await delay(500)
        full = await person.status()
        return JSON.stringify([full.stored, full.lost]) === seen
      })
      const [queue] = full.exports
      assert.ok(full.stored.bytes <= 1024 * 1024)
      assert.ok(queue.unsent > 0)
      // The attempt's launch stays while anything of the attempt does. The rest of what the store had
      // before it went away left the history too, and is no loss to it.
      const kept = await person.events()
      assert.equal(kept.filter(({ type }) => type === 'launch').length, 1)
      assert.equal(queue.unsent, full.lost.removed - (before.delivered - 1))
      assert.equal(queue.waiting, full.stored.events - 1)
      await database.up()
      await owner().check()
      await delivered()
      const after = await exported()
      assert.deepEqual(
        [after.delivered, after.unsent],
        [before.delivered + queue.waiting, queue.unsent]
      )
      const all = await rows()
      const [root, ...others] = byKind(all, 'AGENT')
      assert.deepEqual(others, [])
      assert.ok(attribute(root, '_version') > attribute(begun, '_version'), 'it was sent again')
      assert.deepEqual(
        [root.start_ns, attribute(root, 'quirky.origin')],
        [begun.start_ns, 'new'],
        'an attempt keeps how it began'
      )
      assert.equal(all[0].span_id, root.span_id, 'nothing in the attempt starts before it')
      const tools = byKind(all, 'TOOL')
      const calls = tools.map((row) => attribute(row, 'gen_ai.tool.call.id'))
      assert.equal(new Set(calls).size, tools.length)
      assert.ok(tools.length < FULL_TURNS * CALLS_IN_TURN)
      note(`a turn took ${connected} ms with the store, at most ${Math.max(...offline)} ms without`)
      note(
        `${after.delivered} events were sent, ${after.unsent} dropped, ${full.lost.missing} lost before Observe`
      )
    }
  },
  {
    title: 'stops adding at the store’s own limit, and still completes what it holds',
    replies: [{ toolCalls: Array.from({ length: 12 }, () => bash('true')) }, { text: MARKER }],
    maxSpans: 6,
    async run({ chat, delivered, exported, rows }) {
      await chat.send('work')
      await delivered()
      const all = await rows()
      assert.equal(all.length, 6)
      assert.ok((await exported()).refused >= 9)
      assert.equal(attribute(byKind(all, 'AGENT')[0], 'quirky.outcome'), 'success')
    }
  },
  {
    title: 'erases what a cut-off write still added, and confirms only then',
    replies: [...twoCalls(), ...twoCalls(), ...twoCalls()],
    async run(opened, { note }) {
      const { chat, database, delivered, exported, person, collection, rows, advance } = opened
      await chat.send('work')
      await delivered()
      const [{ project_id: project }] = await rows()
      const held = Promise.withResolvers()
      const landed = Promise.withResolvers()
      database.faults.push(async ({ forward }) => {
        await held.promise
        await forward()
        landed.resolve()
      })
      await chat.send('more work')
      await eventually('an export on its way', () => database.faults.length === 0)
      const erased = await person.erase(500)
      assert.equal(erased.deletions[0].status, 'pending')
      assert.equal((await rows()).length, 0, 'the first delete removed what was there')
      held.resolve()
      await landed.promise
      const late = (await rows()).length
      assert.ok(late > 0, 'the cut-off write landed after the delete')
      const confirmation = async () =>
        (await person.status()).deletions[0].stores.find(({ id }) => id === STORE)
      assert.equal((await confirmation()).acknowledgedAt, null)
      await delay(200)
      advance(MINUTE)
      await eventually('the confirmation', async () => (await confirmation()).acknowledgedAt)
      assert.equal((await confirmation()).keepsDeletedBytes, true)
      assert.equal((await rows()).length, 0)
      note(`${late} spans landed late and are gone`)

      await chat.send('after')
      await chat.send('again')
      await delivered()
      const replayed = await rows()
      assert.ok(replayed.length > 0)
      assert.ok(replayed.every((row) => attribute(row, 'quirky.collection') !== collection))
      assert.ok((await exported()).delivered > 0)
      assert.equal(
        (await person.status()).lost.missing,
        0,
        'nothing before the new collection counts'
      )
      const files = database.filesWith(project)
      assert.ok(files.length > 0, 'the deleted bytes are still in its files')
      note(`its files still hold deleted bytes: ${files.join(', ')}`)
    }
  },
  {
    title:
      'doesn’t confirm an erase while an earlier write can land, even if its retry was answered',
    replies: twoCalls(),
    async run({ chat, database, delivered, exported, person, rows, advance, startedAt }, { note }) {
      const held = Promise.withResolvers()
      const landed = Promise.withResolvers()
      database.faults.push(async ({ forward }) => {
        await held.promise
        await forward()
        landed.resolve()
      })
      // The write times out after 5 seconds, so this erase comes when only the write explains a wait.
      await delay(startedAt + NEW_HOST_MS - 4500 - Date.now())
      await chat.send('work')
      await chat.stop()
      await eventually('the timeout', async () => (await exported()).lastFailure === 'timeout')
      advance(MINUTE)
      await chat.start()
      await chat.send('go on')
      await delivered()
      assert.ok((await rows()).length > 0)
      await person.stop()
      assert.ok(Date.now() > startedAt + NEW_HOST_MS)
      const erased = await person.erase(2000)
      assert.equal((await rows()).length, 0)
      assert.equal(erased.deletions[0].status, 'pending')
      held.resolve()
      await landed.promise
      const late = (await rows()).length
      assert.ok(late > 0, 'the first write landed after the delete')
      await eventually('the confirmation', async () => {
        const [deletion] = (await person.status()).deletions
        return deletion.status === 'complete'
      })
      assert.equal((await rows()).length, 0)
      note(`${late} spans landed late and are gone`)
    }
  },
  {
    title: 'removes what is past its age, and what no grant accounts for',
    replies: twoCalls(),
    limits: { maxAgeDays: 1 },
    async run({ chat, database, delivered, rows, stopHost, startHost, advance, owner }) {
      await chat.send('work')
      await chat.stop()
      await delivered()
      const [{ spans }] = database.exports
      const stray = structuredClone(spans.find(({ name }) => name.startsWith('chat')))
      stray.spanId = 'f'.repeat(16)
      const named = (name) => stray.attributes.find(({ key }) => key === name).value
      named('quirky.collection').stringValue = 'erased-before'
      await database.write([stray])
      const count = (await rows()).length
      await stopHost()
      await startHost()
      await owner().check()
      await eventually('the stray span to go', async () => (await rows()).length === count - 1)
      await stopHost()
      advance(DAY + MINUTE)
      await startHost()
      await owner().check()
      await eventually('the old spans to go', async () => (await rows()).length === 0)
    }
  }
]

/** Runs every case on the real programs with a stand-in model, one chat and one database each. */
async function runTraceExportChecks(command, downloads, only) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-trace-export-'))
  let failures = 0
  try {
    const { program, version } = await fetchTrajectdb(downloads)
    const { piBoltVersion } = await readVersions(command)
    console.log(`Pi-Bolt ${piBoltVersion} into TrajectDB ${version}`)
    const host = await loadHost(folder)
    for (const [index, { title, run, ...setup }] of cases.entries()) {
      if (only && !title.includes(only)) {
        continue
      }
      const own = path.join(folder, `case-${index}`)
      mkdirSync(own)
      const opened = await openCase({ host, command, program, folder: own }, setup)
      try {
        await run(opened, { note: (text) => console.log(`  ${text}`) })
        console.log(`✓ ${title}`)
      } catch (error) {
        failures += 1
        console.log(`✗ ${title}\n    ${[error.stack, ...opened.chat.log].join('\n    ')}`)
      } finally {
        await opened.close()
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
  return failures === 0 ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, downloads, option, only] = process.argv.slice(2)
  if (!command || !downloads || (option && (option !== '--only' || !only))) {
    console.error(
      'Usage: run-trace-export-checks.mjs <pi-bolt program> <TrajectDB download folder> [--only <part of a title>]'
    )
    process.exit(2)
  }
  process.exitCode = await runTraceExportChecks(
    path.resolve(command),
    path.resolve(downloads),
    only
  )
}
