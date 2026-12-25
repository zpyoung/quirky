import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  BRANCHES_BACK,
  branchBack,
  shippedExtension,
  eventually,
  loadHost,
  openHost
} from './harness-bridge-host.mjs'
import {
  COMPILE,
  COMPILE_ERROR,
  editOrders,
  PROJECT_FILES,
  READ_ORDERS,
  RUN_TESTS
} from './logs-and-edits.mjs'
import { ask, blocks, call, callsAsTold } from './told-tool-calls.mjs'

const MODULE = 'shorter-output'
const ON = { modules: [MODULE], allowUntested: true }
const RECALL = 'quirky_recall_output'
const PI_TOOLS = ['read', 'bash', 'edit', 'write', 'grep', 'find']
const SHORTENED = /^(?:\[tool error\] )?\[(?:Shortened|Left out): /
const SAID = 'the user’s own words: keep the v1 fields'

const recall = (input) => call(RECALL, input)
const bash = (command) => call('bash', { command })
const digest = (text) => createHash('sha256').update(text).digest('hex')
const list = (value) => (Array.isArray(value) ? value : [])
const textOf = (content) =>
  typeof content === 'string'
    ? content
    : list(content)
        .map(({ text }) => text)
        .join('')

/** Every call and result of a request, read with none of Quirky's own code. */
const READERS = {
  'anthropic-messages': (body) =>
    blocks(body).flatMap((block) =>
      block.type === 'tool_use'
        ? [{ calls: block.id }]
        : block.type === 'tool_result'
          ? [{ answers: block.tool_use_id, text: textOf(block.content) }]
          : []
    ),
  'openai-completions': ({ messages }) =>
    messages.flatMap(({ role, content, tool_calls: calls, tool_call_id: id }) =>
      role === 'tool'
        ? [{ answers: id, text: textOf(content) }]
        : list(calls).map((one) => ({ calls: one.id }))
    ),
  'openai-responses': ({ input }) =>
    input.flatMap(({ type, call_id: id, output }) =>
      type === 'function_call'
        ? [{ calls: id }]
        : type === 'function_call_output'
          ? [{ answers: id, text: textOf(output) }]
          : []
    ),
  // Google's calls have no ids, so each is told by its tool and place.
  'google-generative-ai': ({ contents }) => {
    let calls = 0
    let answers = 0
    return contents
      .flatMap(({ parts }) => parts)
      .flatMap(({ functionCall, functionResponse }) =>
        functionCall
          ? [{ calls: `${functionCall.name} ${calls++}` }]
          : functionResponse
            ? [
                {
                  answers: `${functionResponse.name} ${answers++}`,
                  text: functionResponse.response.output ?? functionResponse.response.error
                }
              ]
            : []
      )
  }
}
READERS['mistral-conversations'] = READERS['openai-completions']

/** The tool results of a request, once each is known to answer the call just before it. */
function results(body, format = 'anthropic-messages') {
  const parts = READERS[format](body)
  const answered = parts.filter(({ answers }) => answers !== undefined)
  for (const [at, { calls, answers, text }] of parts.entries()) {
    if (answers !== undefined) {
      assert.equal(answers, parts[at - 1]?.calls, 'a result follows its own call')
      assert.ok(text.length > 0, 'a result is never empty')
    } else {
      assert.equal(parts[at + 1]?.answers, calls, 'a call has its result')
    }
  }
  return answered.map(({ text }) => text)
}

/** What Pi itself saved of each tool result, oldest first. */
const savedResults = (chat) =>
  Object.values(JSON.parse(chat.savedSessions()))
    .flatMap((file) => file.trim().split('\n'))
    .map((line) => JSON.parse(line).message)
    .filter((message) => message?.role === 'toolResult')
    .map(({ content }) => textOf(content))

const lastResults = (chat) => results(chat.requests().at(-1))
const operationIn = (text) => /operation "([a-f0-9]{16})"/.exec(text)?.[1]
const status = async (chat) => (await chat.agentData(`status:quirky:${MODULE}`))?.head
const isShortened = (text) => SHORTENED.test(text)
const toolNames = ({ tools }) => tools.map(({ name }) => name)
/** A request without what the marks of its cache add. */
const plain = (body) =>
  JSON.stringify(body, (key, value) => (key === 'cache_control' ? undefined : value))

async function openChat(chat, decision = ON) {
  await chat.decide('extension', decision)
  await chat.start()
}

/** Asks for an original and returns the answer the model got. */
async function recalled(chat, input) {
  await ask(chat, recall(input))
  return lastResults(chat).at(-1)
}

/** Each line of an excerpt is one of the original's, and every gap says where it is. */
function assertExcerpt(shown, original) {
  const [notice, ...excerpt] = shown.split('\n')
  assert.match(notice, SHORTENED)
  const whole = original.split('\n')
  let at = 0
  for (const line of excerpt) {
    const gap = /^\[lines (\d+)-(\d+) left out\]$/.exec(line)
    if (gap) {
      assert.equal(Number(gap[1]), at + 1)
      at = Number(gap[2])
    } else {
      assert.equal(line, whole[at])
      at += 1
    }
  }
  assert.equal(at, whole.length)
}

/** Refuses each request a provider would, by what `refuses` finds in it. */
const refusing = (refuses) => (request) =>
  refuses(request) ? { status: 400, message: 'tool_result: invalid content' } : callsAsTold(request)

/** The stand-in answers only in its own format. */
const refusingOtherFormats = refusing((request) => !request.path.includes('/v1/messages'))

const holdsShortened = ({ body }) => /\[(?:Shortened|Left out): /.test(JSON.stringify(body))

const cases = [
  {
    title: 'a long log goes out short from its first request on, and any of it can be read back',
    async run(chat) {
      await openChat(chat)
      await ask(chat, RUN_TESTS, COMPILE)
      await chat.send(`say ${SAID}`)
      const saved = savedResults(chat)
      const [passed, failed] = lastResults(chat)
      assertExcerpt(passed, saved[0])
      assertExcerpt(failed, saved[1])
      assert.match(passed, /the command succeeded/)
      assert.match(failed, /failed with exit code 2/)
      assert.ok(failed.includes(COMPILE_ERROR) && failed.endsWith('Command exited with code 2'))
      assert.ok(!passed.includes(COMPILE_ERROR))
      assert.ok(passed.length < saved[0].length / 5 && failed.length < saved[1].length / 2)
      assert.ok(plain(chat.requests().at(-1)).includes(SAID))

      const seen = chat.requests().map((body) => results(body))
      assert.ok(seen.every((texts) => texts.every((text, at) => text === [passed, failed][at])))

      const answer = await recalled(chat, { operation: operationIn(failed), from: 290, to: 310 })
      const [header, text] = [
        answer.slice(0, answer.indexOf('\n\n')),
        answer.slice(answer.indexOf('\n\n') + 2)
      ]
      assert.match(header, /^Lines 290-310 of \d+/)
      assert.ok(header.includes(digest(saved[1]).slice(0, 12)))
      assert.ok(text.startsWith(saved[1].split('\n').slice(289, 310).join('\n')))
      assert.match(await recalled(chat, { operation: '0'.repeat(16) }), /no kept output like that/)
      assert.match(await recalled(chat, { operation: operationIn(failed), from: 9000 }), /has only/)

      assert.ok(!savedResults(chat).some(isShortened), 'the saved chat has every original')
      const rows = await chat.statusRows()
      assert.ok(
        rows.some((row) =>
          /^Shorter output: The last request left out about \d+ KB from 2 /.test(row)
        )
      )
      assert.ok(chat.ownFilesUnchanged())
    }
  },
  {
    title: 'a failure the shell hides is not called a success, and shows every error',
    async run(chat) {
      await openChat(chat)
      const hiding = ['bin/tsc --noEmit 2>&1 | tail -n 700', 'bin/tsc --noEmit || true']
      await ask(chat, COMPILE, ...hiding.map(bash))
      const [failed, ...hidden] = lastResults(chat)
      const errors = (text) => text.split('\n').filter((line) => line.includes(': error '))
      assert.equal(errors(failed).length, 2)
      for (const [at, shown] of hidden.entries()) {
        assertExcerpt(shown, savedResults(chat)[at + 1])
        assert.match(shown, /The shell reported no failure, but/)
        assert.ok(!shown.includes('succeeded'))
        assert.deepEqual(errors(shown), errors(failed))
      }
    }
  },
  {
    title: 'a file shown beside a build stays whole',
    async run(chat) {
      await openChat(chat)
      await ask(
        chat,
        bash('bin/vitest > /dev/null; head -n 160 src/orders.ts'),
        bash('bin/vitest > /dev/null && tail -n 160 src/orders.ts')
      )
      assert.ok(lastResults(chat).every((text) => text.length > 4000))
      assert.deepEqual(lastResults(chat), savedResults(chat))
    }
  },
  {
    title: 'a read that only says a line is too long doesn’t replace the lines read before',
    options: {
      files: { 'src/packed.js': `${'x'.repeat(60_000)}\n${PROJECT_FILES['src/orders.ts']}` }
    },
    async run(chat) {
      await openChat(chat)
      const packed = (range) => call('read', { path: 'src/packed.js', ...range })
      await ask(chat, packed({ offset: 2, limit: 150 }), packed())
      const [lines, notice] = lastResults(chat)
      assert.match(notice, /^\[Line 1 is [^\n]*\]$/)
      assert.ok(lines.includes('value149 = 149'))
      assert.deepEqual([lines, notice], savedResults(chat))
    }
  },
  {
    title: 'an outdated read gives way to the newer one, and comes back by file and revision',
    async run(chat) {
      await openChat(chat)
      await ask(chat, READ_ORDERS, READ_ORDERS)
      let [first, again] = lastResults(chat)
      assert.ok(!isShortened(first))
      assert.match(again, /^\[Left out: src\/orders\.ts still had the same 161 lines/)
      await ask(chat, editOrders(7), READ_ORDERS)
      const saved = savedResults(chat)
      const shown = lastResults(chat)
      ;[first, again] = shown
      assert.match(first, /^\[Left out: an earlier read of src\/orders\.ts/)
      assert.equal(shown.at(-1), saved.at(-1))
      assert.ok(saved.at(-1).includes('value7 = 7 // changed'))

      const older = digest(saved[0])
      const byRevision = await recalled(chat, {
        path: './src/orders.ts',
        revision: older.slice(0, 12),
        from: 8,
        to: 8
      })
      assert.ok(byRevision.includes('value7 = 7 // first'))
      assert.ok(byRevision.includes(`showed revision ${digest(saved.at(-1)).slice(0, 12)}`))
      assert.match(byRevision, /Superseded/)
      const newest = digest(saved.at(-1))
      assert.match(
        await recalled(chat, { path: 'src/orders.ts', revision: newest.slice(0, 12) }),
        /no kept output like that/
      )
      assert.match(await recalled(chat, {}), /superseded by a later read/)
    }
  },
  {
    title: 'going back in the chat takes back what a note says of a read that came later',
    ownExtension: BRANCHES_BACK,
    async run(chat) {
      await openChat(chat, { modules: ['run-summary'] })
      await ask(chat, READ_ORDERS, READ_ORDERS)
      await ask(chat, editOrders(7), READ_ORDERS)
      await chat.stop()
      await openChat(chat)
      await chat.send('say more')
      const later = lastResults(chat)
      assert.ok(later.slice(0, 2).every((text) => /You read these lines again later/.test(text)))
      assert.ok(!isShortened(later.at(-1)))
      await branchBack(chat, 2)
      await chat.send('say more')
      const [first, again, ...others] = lastResults(chat)
      assert.deepEqual(others, [])
      assert.equal(first, savedResults(chat)[0])
      assert.match(again, /^\[Left out: src\/orders\.ts still had the same 161 lines/)
    }
  },
  {
    title: 'pins, tools held back and the user’s words are the same in a shorter request',
    async run(chat) {
      await openChat(chat, {
        modules: [MODULE, 'pinned-context', 'tool-selection'],
        allowUntested: true
      })
      const pin = { kind: 'pin', id: 'pin-1', text: 'pin: never edit the lockfile', scope: 'chat' }
      assert.equal((await chat.change({ ...pin, section: 'working', required: true })).ok, true)
      await chat.send(`say ${SAID}`)
      await eventually('the tools for exploring', async () => {
        await chat.send('/quirky-tools verify', async () => chat.agentData('notice:latest'))
        return ((await chat.agentData('status:quirky:tool-selection'))?.head ?? '').startsWith(
          'Tools for: verify'
        )
      })
      await ask(chat, RUN_TESTS, COMPILE, READ_ORDERS)
      const body = chat.requests().at(-1)
      const [passed, failed, read] = results(body)
      assert.ok(isShortened(passed) && isShortened(failed) && !isShortened(read))
      assert.ok(failed.includes(COMPILE_ERROR))
      assert.equal(plain(body).split('pin: never edit the lockfile').length - 1, 1)
      assert.ok(plain(body).includes(SAID))
      const names = toolNames(body)
      assert.ok(names.includes(RECALL) && !names.includes('edit') && !names.includes('write'))
      // The inspector measures what was sent, not what Pi would have sent.
      const { lastRequest } = await eventually('the inspector', async () => {
        const context = await chat.inspect()
        return context.lastRequest && context
      })
      const conversation = JSON.stringify(body.messages).length / 4
      assert.equal(lastRequest.copies, 1)
      assert.ok(Math.abs(lastRequest.parts.conversation - conversation) < conversation / 5)
    }
  },
  {
    title: 'a refused request is sent again unchanged in the same turn, and the rest stay whole',
    options: { reply: refusing(holdsShortened) },
    async run(chat) {
      await openChat(chat)
      await ask(chat, RUN_TESTS)
      const [, refused, repeated] = chat.requests()
      assert.equal(chat.requests().length, 3)
      assert.ok(isShortened(results(refused)[0]))
      assert.deepEqual(results(repeated), savedResults(chat))
      assert.equal(await chat.reply(), 'done')
      assert.match(await status(chat), /^Shorter output is off: the provider refused/)
      await ask(chat, COMPILE)
      assert.deepEqual(lastResults(chat), savedResults(chat))
      await eventually('the chat to say so', async () =>
        (await chat.statusRows()).some((row) =>
          row.startsWith('Shorter output: The provider refused')
        )
      )
    }
  },
  {
    title: 'a refusal that isn’t about the shorter output leaves it on',
    options: {
      reply: ({ index, body }) =>
        index === 1 || index === 2
          ? { status: 400, message: 'tool_result: invalid content' }
          : callsAsTold({ body })
    },
    async run(chat) {
      await openChat(chat)
      await chat.send(`call:${JSON.stringify([RUN_TESTS])}`, () => chat.requests().length === 3)
      await eventually('the turn to end', async () =>
        (await chat.turns()).every(({ state }) => state !== 'running')
      )
      assert.deepEqual(
        chat
          .requests()
          .slice(1)
          .map((body) => isShortened(results(body)[0])),
        [true, false]
      )
      await chat.send('say more')
      assert.ok(isShortened(lastResults(chat)[0]))
      assert.equal(await status(chat), undefined)
    }
  },
  ...Object.keys(READERS)
    .slice(1)
    .map((format) => ({
      title: `${format}: a shorter request keeps its pairs, and the unchanged one follows a refusal`,
      options: { anyFormat: true },
      reply: refusingOtherFormats,
      async run(chat) {
        await openChat(chat)
        await ask(chat, RUN_TESTS, COMPILE, READ_ORDERS, editOrders(3), READ_ORDERS)
        await chat.stop()
        const before = chat.requests().length
        chat.speak(format)
        await chat.start()
        await chat.send(`say ${SAID}`, () => chat.requests().length >= before + 2)
        const [shorter, whole] = chat.requests().slice(before)
        const texts = results(shorter, format)
        const saved = savedResults(chat)
        assert.deepEqual(texts.map(isShortened), [true, true, true, false, false])
        assert.ok(texts[1].includes(COMPILE_ERROR))
        assert.deepEqual(
          results(whole, format).map((text) => text.replace(/^\[tool error\] /, '').trim()),
          saved.map((text) => text.trim())
        )
        // Putting the originals back gives the unchanged request, so nothing else differs.
        let restored = JSON.stringify(shorter)
        for (const [at, text] of texts.entries()) {
          restored = restored.replace(JSON.stringify(text), () =>
            JSON.stringify(results(whole, format)[at])
          )
        }
        assert.equal(restored, JSON.stringify(whole))
      }
    })),
  {
    title: 'after a compaction the originals can still be found, and new output is shortened',
    options: {
      keepRecentTokens: 10,
      reply: (request) =>
        request.body.tools ? callsAsTold(request) : { text: 'summary of the earlier messages' }
    },
    async run(chat) {
      await openChat(chat)
      await ask(chat, COMPILE)
      const original = savedResults(chat)[0]
      await chat.send('say more')
      await chat.compact()
      const summarized = chat.requests().find(({ tools }) => !tools)
      assert.ok(!/\[Shortened: /.test(JSON.stringify(summarized)), 'the summary has the original')
      await ask(chat, RUN_TESTS)
      const body = chat.requests().at(-1)
      assert.ok(plain(body).includes('summary of the earlier messages'))
      assert.ok(isShortened(results(body).at(-1)))
      const listed = await recalled(chat, {})
      const operation = new RegExp(
        `operation ([a-f0-9]{16}), [^\\n]*${digest(original).slice(0, 12)}`
      )
      const answer = await recalled(chat, {
        operation: operation.exec(listed)[1],
        from: 301,
        to: 301
      })
      assert.ok(answer.endsWith(COMPILE_ERROR) || answer.includes(`${COMPILE_ERROR}\n`))
    }
  },
  {
    title: 'a request with a compaction its provider signed is left as it is',
    options: {
      anyFormat: true,
      model: { samplingParams: { context_management: [{ type: 'compaction' }] } }
    },
    reply: refusingOtherFormats,
    async run(chat) {
      await openChat(chat)
      await ask(chat, RUN_TESTS)
      assert.ok(isShortened(lastResults(chat)[0]))
      await chat.stop()
      const before = chat.requests().length
      chat.speak('openai-responses')
      await chat.start()
      await chat.send('say more', () => chat.requests().length > before)
      const request = chat.requests()[before]
      assert.ok(request.context_management)
      assert.deepEqual(results(request, 'openai-responses'), savedResults(chat))
    }
  },
  {
    title: 'nothing is shortened unless Quirky has the original',
    async run(chat) {
      chat.database.exec('CREATE TABLE journal_kept_outputs (other TEXT)')
      await openChat(chat)
      await ask(chat, RUN_TESTS, READ_ORDERS, editOrders(1), READ_ORDERS)
      assert.deepEqual(lastResults(chat), savedResults(chat))
      chat.database.exec('DROP TABLE journal_kept_outputs')
    }
  },
  {
    title: 'an expired original says so, and a restarted chat keeps what it can show again',
    async run(chat) {
      await openChat(chat)
      await ask(chat, COMPILE)
      const operation = operationIn(lastResults(chat)[0])
      chat.database.exec('UPDATE journal_kept_outputs SET kept_at = 0')
      assert.match(
        await recalled(chat, { operation }),
        /^Expired: operation [^]*nothing else is shown/
      )
      const before = lastResults(chat)[0]
      await chat.stop()
      await chat.start()
      await chat.send('say more')
      assert.equal(lastResults(chat)[0], before)
      const answer = await recalled(chat, { operation, from: 301, to: 301 })
      assert.ok(answer.includes(COMPILE_ERROR))
    }
  },
  {
    title: 'another chat on this host can’t read them',
    async run(chat) {
      await openChat(chat)
      await ask(chat, COMPILE)
      const operation = operationIn(lastResults(chat)[0])
      const other = await chat.fork('another-chat')
      await other.start()
      assert.match(await recalled(other, { operation }), /no kept output like that/)
      assert.match(await recalled(other, {}), /^Nothing is kept yet/)
    }
  },
  {
    title: 'turning it off sends everything whole again and takes the tool away',
    async run(chat) {
      await openChat(chat)
      await ask(chat, RUN_TESTS)
      assert.ok(isShortened(lastResults(chat)[0]))
      await chat.decide('extension', { modules: [] })
      await chat.send('say more')
      assert.deepEqual(lastResults(chat), savedResults(chat))
      assert.deepEqual(toolNames(chat.requests().at(-1)), PI_TOOLS)
    }
  },
  {
    title: 'a tool of the user’s with the same name keeps it, and nothing is shortened',
    ownExtension: `export default (pi) => {
      pi.registerTool({
        name: '${RECALL}', label: 'mine', description: 'Mine', parameters: { type: 'object', properties: {} },
        execute: async () => ({ content: [{ type: 'text', text: 'mine' }], details: {} })
      })
    }`,
    async run(chat) {
      await openChat(chat)
      await ask(chat, RUN_TESTS)
      assert.deepEqual(lastResults(chat), savedResults(chat))
      assert.equal(await recalled(chat, {}), 'mine')
      assert.match(await status(chat), /^Shorter output is off: another tool/)
    }
  },
  ...[
    { title: 'a Quirky from before it sends everything whole', olderHost: true },
    { title: 'a version nobody tested never runs it', options: { reportedVersion: '1.99.0' } }
  ].map((one) => ({
    ...one,
    async run(chat) {
      await openChat(chat, one.olderHost ? { modules: ['run-summary'] } : ON)
      await ask(chat, RUN_TESTS)
      assert.deepEqual(lastResults(chat), savedResults(chat))
      assert.deepEqual(toolNames(chat.requests().at(-1)), PI_TOOLS)
    }
  }))
]

/** Takes the module out of `host`, as in a release from before it, until the result is called. */
function forgetModule({ HARNESS_MODULE_CONTRACTS: contracts }) {
  const at = contracts.findIndex(({ id }) => id === MODULE)
  const [contract] = contracts.splice(at, 1)
  assert.equal(contract.id, MODULE)
  return () => contracts.splice(at, 0, contract)
}

/** Runs every case on the real program with a stand-in model, one chat each. */
async function runShorterOutputChecks(command, only, print = console.log) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-shorter-output-'))
  let failures = 0
  try {
    const host = await loadHost(folder)
    const extension = await shippedExtension(host)
    for (const { title, run, olderHost, reply = callsAsTold, ownExtension, options } of cases) {
      if (only && !title.includes(only)) {
        continue
      }
      const remember = olderHost ? forgetModule(host) : () => {}
      const chat = await openHost(host, {
        command,
        extension,
        files: PROJECT_FILES,
        reply,
        ownExtension,
        ...options
      })
      try {
        await run(chat)
        print(`✓ ${title}`)
      } catch (error) {
        failures += 1
        print(`✗ ${title}\n    ${error.stack}\n    ${chat.log.join('\n    ')}`)
      } finally {
        await chat.close()
        remember()
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
  return failures === 0 ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, only] = process.argv.slice(2)
  if (!command) {
    console.error('Usage: run-shorter-output-checks.mjs <pi-bolt program> [part of a title]')
    process.exit(2)
  }
  process.exitCode = await runShorterOutputChecks(path.resolve(command), only)
}
