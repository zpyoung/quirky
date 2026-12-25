import assert from 'node:assert/strict'
import { currentRow, FILES } from './check-plan-cases.mjs'
import { buildExtension, eventually, LASTS_AS_A_CHECK } from './harness-bridge-host.mjs'

const ON = { modules: ['check-correction'] }
const ASKS = 'Quirky read the checks this change needs'
const EDITED = 'src/retry.js'

const write = (content) => ({ name: 'write', input: { path: EDITED, content: `${content}\n` } })
const bash = (command) => ({ name: 'bash', input: { command } })
const CHECK = bash(`sh check.sh ${EDITED}`)
const BREAK = [[write('broken')], [CHECK]]
const REPAIR = [[write('fixed')], [CHECK]]

/** The workspace of the checklist's cases, with a check that says what it found and where. */
const CORRECTED = {
  ...FILES,
  'check.sh': `${LASTS_AS_A_CHECK}grep -q fixed "$1" && exit 0\necho "$1:7: expected fixed, got $(cat "$1")"\nexit 1\n`
}

/** The same check through a real test runner, which prints a summary and a dump below the failure. */
const RUNNER = {
  ...FILES,
  'check.sh': `${LASTS_AS_A_CHECK}exec '${process.execPath}' --test --test-reporter=spec retry.test.mjs\n`,
  'retry.test.mjs': `import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

test('retries twice', () => {
  assert.equal(readFileSync('${EDITED}', 'utf8').trim(), 'fixed')
})
`
}

/** Dollars for each model call of the stand-in, which reads one token. */
const priced = (dollars) => ({
  model: { cost: { input: dollars * 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 } }
})

const blocksOf = ({ content }) =>
  typeof content === 'string' ? [{ type: 'text', text: content }] : content
const textsOf = ({ messages }) =>
  messages.flatMap((message) =>
    message.role === 'user'
      ? blocksOf(message).flatMap((block) => (block.type === 'text' ? [block.text] : []))
      : []
  )

/** Plays the steps the newest message spells out, or `correct` once a correction is asked for.
 *  Each step is one reply with its tool calls. `seen` runs before every reply to a correction. */
export function plays(correct, seen = async () => {}) {
  return async ({ body }) => {
    const { messages } = body
    const asked = messages.findLastIndex(
      (message) => message.role === 'user' && blocksOf(message).some(({ type }) => type === 'text')
    )
    const text = blocksOf(messages[asked]).findLast(({ type }) => type === 'text').text
    const isCorrection = text.startsWith(ASKS)
    if (isCorrection) {
      await seen()
    }
    const steps = isCorrection ? correct : text.startsWith('[') ? JSON.parse(text) : []
    const done = messages
      .slice(asked)
      .filter((message) => blocksOf(message).some(({ type }) => type === 'tool_result')).length
    return steps[done] ? { toolCalls: steps[done] } : { text: 'That is all.' }
  }
}

const ask = (chat, steps, until) => chat.send(JSON.stringify(steps), until)
/** Every correction the model was ever sent, told apart by the request that first carried it. */
const asked = (chat) =>
  chat.requests().filter((body) => textsOf(body).at(-1).startsWith(ASKS) && !toolResultLast(body))
const toolResultLast = ({ messages }) =>
  blocksOf(messages.at(-1)).every(({ type }) => type === 'tool_result')
/** Turns the module off while Pi runs, starts Pi again without it, then without any of Quirky's. */
async function turnsOff(chat, check) {
  await chat.decide('extension', { modules: ['run-summary'] })
  await chat.send('Is the module off?')
  check(chat.requests().at(-1))
  await chat.stop()
  await chat.start()
  await chat.send('Is it off after a restart?')
  check(chat.requests().at(-1))
  await chat.stop()
  await chat.decide('extension', {}, 'decline')
  await chat.start()
  assert.ok(!chat.launches().at(-1).includes('/harness-extensions/'))
  await chat.send('Is every module off?')
  check(chat.requests().at(-1))
}
const correctionOf = async (chat) => (await currentRow(chat))?.checklist.correction
const ends = (chat, outcome, reason = null) =>
  eventually(`a correction that ended as ${outcome}`, async () => {
    const correction = await correctionOf(chat)
    return correction?.outcome === outcome && correction.reason === reason && correction
  })
/** The row's list in the middle of a turn, once it covers the check that has just ended. */
const shownAfterCheck = (chat) =>
  eventually('a row that covers the last check', async () => {
    const isRunning = ({ body }) => body.kind === 'tool-call' && body.state === 'running'
    if ((await chat.rows()).some(isRunning)) {
      return null
    }
    const [now, row] = [await chat.checks().current(), await currentRow(chat)]
    const judgedAs = ({ revision }) => revision.split('.')[0]
    return row && judgedAs(row.checklist) === judgedAs(now) && row.checklist
  })
/** The list as judged after the last turn ended, whether or not its row is written yet. */
const judged = (chat) => chat.checks().checklist()
const states = async (chat) =>
  Object.fromEntries((await judged(chat)).items.map(({ id, status }) => [id, status]))
const idle = async (chat) => (await chat.turns()).every(({ state }) => state !== 'running')
const settles = (chat) => eventually('the chat to be idle', () => idle(chat))
/** A report that comes from outside the run, as a CI watcher's would. It names no agent. */
const lateReport = (chat) =>
  chat.checks().decideCorrection({
    source: 'late-ci',
    turnId: null,
    calls: [],
    stop: new AbortController().signal,
    messageTakenAt: null,
    messageWaiting: () => false
  })

async function start(chat, choice = ON) {
  await chat.decide('extension', choice)
  await chat.start()
}

/** Holds the end of each run open until told to go on. */
const HOLDS_THE_END = `
import { existsSync, writeFileSync } from 'node:fs'
const file = (name) => process.env.PI_CODING_AGENT_DIR + '/' + name
const holdsTheEnd = (pi) => {
  pi.on('agent_before_settle', async () => {
    writeFileSync(file('held'), '')
    while (existsSync(file('hold'))) await new Promise((resolve) => setTimeout(resolve, 20))
  })
}
`
/** One more extension of the user's. Pi asks it after Quirky's, which it loads first. */
const HOLDS_AFTER = `${HOLDS_THE_END}\nexport default holdsTheEnd`
const HOLDS_BEFORE = `
import extension from './pi-bolt'
${HOLDS_THE_END}
export default (pi) => {
  holdsTheEnd(pi)
  extension(pi)
}
`
const held = (chat) =>
  eventually('the run to wait at its end', () => {
    try {
      return chat.readAgentFile('held') === ''
    } catch {
      return false
    }
  })

/** One more extension of the user's, which opens a run of its own once the first one is over, or
 *  once the agent was started again. */
const goesOn = (steps) => `
import { existsSync, rmSync } from 'node:fs'
const goOn = (pi) => {
  const wanted = process.env.PI_CODING_AGENT_DIR + '/go-on'
  if (existsSync(wanted)) {
    rmSync(wanted)
    const content = ${JSON.stringify(JSON.stringify(steps))}
    pi.sendMessage({ customType: 'goes-on', content, display: true }, { triggerTurn: true })
  }
}
export default (pi) => {
  pi.on('agent_settled', () => goOn(pi))
  pi.on('session_start', () => void setTimeout(() => goOn(pi), 500))
}
`
/** One more extension of the user's, which wants no run to go on. */
const DECLINES = `
export default (pi) => pi.on('agent_before_settle', (event) =>
  event.continue ? { entries: [], continue: false } : undefined)
`
/** Leaves the request no time to speak of. Some builds lock the clock, so the answer is changed. */
const HARDLY_ANY_TIME = `
import { Socket } from 'node:net'
import extension from './pi-bolt'
const { on } = Socket.prototype
Socket.prototype.on = function (name, listener) {
  return on.call(this, name, name !== 'data' ? listener : (chunk) =>
    listener(String(chunk).replace(/"workMs":\\d+/, '"workMs":1')))
}
export default extension
`

/** Loses the link right as the answer arrives, so the module never hears that it may go on. */
const LOSES_THE_ANSWER = `
import { Socket } from 'node:net'
import extension from './pi-bolt'
const { on } = Socket.prototype
let lost = false
Socket.prototype.on = function (name, listener) {
  return on.call(this, name, name !== 'data' ? listener : (chunk) => {
    if (!lost && String(chunk).includes('"action":"correct"')) {
      lost = true
      this.destroy()
      return
    }
    listener(chunk)
  })
}
export default extension
`
/** Sends every question and report twice at once, and again after Quirky answered. */
const ASKS_TWICE = `
import { Socket } from 'node:net'
import extension from './pi-bolt'
const { write } = Socket.prototype
Socket.prototype.write = function (chunk, ...rest) {
  if (/^{"type":"(?:request|event)"/.test(String(chunk))) {
    write.call(this, chunk)
    setTimeout(() => this.writable && write.call(this, chunk), 200)
  }
  return write.call(this, chunk, ...rest)
}
export default extension
`

/** Pi reads a stop or a message at once but says nothing of it before the hook that holds the run
 *  is done, so the hook is let go only after Pi had ample time to read. */
const readByPi = () => new Promise((resolve) => setTimeout(resolve, 300))
async function stops(chat, letGo) {
  const stopping = chat.cancel()
  await readByPi()
  letGo()
  assert.equal((await stopping).cancelled, true)
}
async function says(chat, letGo) {
  await chat.send('Leave the check alone.', async () => true)
  await readByPi()
  letGo()
}

const chatOf = (correct, more) => ({ files: CORRECTED, reply: plays(correct), ...more })

export const checkCorrectionCases = [
  (() => {
    let replies = 0
    let shown
    let live
    return {
      title: 'a failed check gets one correction with its evidence, and the pass shows at the end',
      chat: chatOf(REPAIR, {
        reply: plays(REPAIR, async () => {
          replies += 1
          shown = replies > REPAIR.length ? await shownAfterCheck(live) : undefined
        })
      }),
      async run(chat, { released }) {
        live = chat
        await start(chat)
        // The check runs beside other calls of the same reply, and one of those ends last.
        await ask(chat, [[write('broken')], [bash('sleep 1'), CHECK, bash('true')]])
        const correction = await ends(chat, 'passed')
        assert.equal(correction.remaining, 0)
        assert.deepEqual(await states(chat), {
          'check:retry-tests': 'passed',
          'check:rendered': 'unverified'
        })
        const [sent, ...more] = asked(chat)
        assert.deepEqual(more, [])
        const message = textsOf(sent).at(-1)
        assert.match(message, /- Failure:\n {2}> src\/retry\.js:7: expected fixed, got broken/)
        assert.match(message, /- Location: src\/retry\.js:7/)
        assert.match(message, /- Expected: `sh check\.sh src\/retry\.js` exits with code 0/)
        assert.match(message, /- Evidence: run:[0-9a-f]{24}, a run in this chat/)
        assert.ok(message.length < 1500)
        assert.equal((await chat.turns()).length, 1)
        // The check had passed by the last reply, but the correction was still at work.
        assert.equal(replies, 3)
        assert.equal(shown.correction, undefined)
        assert.equal(
          shown.items.find(({ id }) => id === 'check:retry-tests').reason,
          'being_corrected'
        )
        const row = await currentRow(chat)
        assert.match(row.text, /1 of 2 passed.*passed after one automatic correction\.$/)
        assert.equal(await chat.agentData('status:quirky:check-correction'), undefined)

        const read = released.AgentJournalRenderItemSchema.parse({
          ...(await chat.rows()).find(({ body }) => body.presentation === row.presentation),
          body: row
        })
        assert.equal(read.body.text, row.text)
      }
    }
  })(),
  {
    title: 'the model still sees what it corrected once the module is off',
    chat: chatOf(REPAIR),
    async run(chat) {
      await start(chat)
      await ask(chat, BREAK)
      await ends(chat, 'passed')
      const corrected = textsOf(chat.requests().at(-1))
      assert.ok(corrected.at(-1).startsWith(ASKS))
      await turnsOff(chat, (body) =>
        assert.deepEqual(textsOf(body).slice(0, corrected.length), corrected)
      )
    }
  },
  {
    title: 'a real test runner’s failure reaches the agent with its test, reason and line',
    chat: chatOf(REPAIR, { files: RUNNER }),
    async run(chat) {
      await start(chat)
      await ask(chat, BREAK)
      await ends(chat, 'passed')
      const [sent, ...more] = asked(chat)
      assert.deepEqual(more, [])
      const message = textsOf(sent).at(-1)
      assert.match(message, /✖ retries twice/)
      assert.match(message, /AssertionError.*\n {2}> {3}'broken' !== 'fixed'/)
      assert.match(message, /- Location: retry\.test\.mjs:5:1\n/)
      assert.ok(message.length < 2000)
    }
  },
  {
    title: 'a failure that stays gets no second correction, in this request or by asking again',
    chat: chatOf([[CHECK]]),
    async run(chat) {
      await start(chat)
      await ask(chat, BREAK)
      const first = await ends(chat, 'failed')
      assert.match((await currentRow(chat)).text, /still fail after one automatic correction/)
      assert.equal(asked(chat).length, 1)

      await chat.send('What went wrong?')
      assert.equal(asked(chat).length, 1)
      assert.deepEqual(await correctionOf(chat), first)

      await ask(chat, [[CHECK]])
      const second = await ends(chat, 'withheld', 'unchanged')
      assert.equal(second.operationId, null)
      assert.equal(asked(chat).length, 1)

      // Other contents are another failure, so a new request may correct that one.
      await ask(chat, [[write('broken again')], [CHECK]])
      await ends(chat, 'failed')
      assert.equal(asked(chat).length, 2)
    }
  },
  {
    title: 'a correction that never runs the check again is not called a pass',
    chat: chatOf([[write('fixed')]]),
    async run(chat) {
      await start(chat)
      await ask(chat, BREAK)
      await ends(chat, 'unconfirmed')
      assert.equal((await states(chat))['check:retry-tests'], 'stale')
      assert.equal(asked(chat).length, 1)
    }
  },
  {
    title: 'open checks that only CI runs keep nobody waiting',
    chat: chatOf(REPAIR),
    async run(chat) {
      await start(chat)
      await ask(chat, REPAIR)
      await settles(chat)
      assert.deepEqual(await states(chat), {
        'check:retry-tests': 'passed',
        'check:rendered': 'unverified'
      })
      assert.deepEqual(asked(chat), [])
      assert.equal((await judged(chat)).correction, undefined)
      assert.equal(chat.requests().length, REPAIR.length + 1)
    }
  },
  {
    title: 'a stop during the correction ends it for good',
    chat: chatOf([[bash('sleep 30')]]),
    async run(chat) {
      await start(chat)
      await ask(chat, BREAK, async () => asked(chat).length === 1)
      await eventually('the correction to be at work', async () =>
        JSON.stringify(await chat.rows()).includes('sleep 30')
      )
      assert.equal((await chat.cancel()).cancelled, true)
      await ends(chat, 'stopped')
      const sent = chat.requests().length
      await chat.send('Never mind.')
      assert.equal(chat.requests().length, sent + 1)
      assert.equal(asked(chat).length, 1)
    }
  },
  ...[
    {
      title: 'a stop before Quirky is asked leaves the allowance unused',
      extension: () => buildExtension(HOLDS_BEFORE),
      interrupt: stops
    },
    {
      title: 'a message before Quirky is asked leaves the allowance unused',
      extension: () => buildExtension(HOLDS_BEFORE),
      interrupt: says,
      expected: ['withheld', 'message-waiting']
    },
    {
      title: 'a stop after Quirky allowed a correction still wins over it',
      ownExtension: HOLDS_AFTER,
      interrupt: stops,
      expected: ['not-started', 'stopped']
    },
    {
      title: 'a message after Quirky allowed a correction still wins over it',
      ownExtension: HOLDS_AFTER,
      interrupt: says,
      expected: ['not-started', 'message-waiting']
    }
  ].map(({ title, extension, ownExtension, interrupt, expected }) => ({
    title,
    extension,
    chat: chatOf(REPAIR, { ownExtension }),
    async run(chat) {
      chat.writeAgentFile('hold')
      await start(chat)
      await ask(chat, BREAK, () => held(chat))
      await interrupt(chat, () => chat.removeAgentFile('hold'))
      await settles(chat)
      if (expected) {
        await ends(chat, ...expected)
      } else {
        assert.equal((await judged(chat)).correction, undefined)
      }
      await chat.send('What is left?')
      assert.equal((await states(chat))['check:retry-tests'], 'failed')
      await turnsOff(chat, () => {})
      assert.ok(!JSON.stringify(chat.requests()).includes(ASKS))
      assert.ok(!chat.savedSessions().includes(ASKS))
    }
  })),
  {
    title: 'a request past its cost limit gets no correction',
    chat: chatOf(REPAIR, priced(2)),
    async run(chat) {
      await start(chat)
      await ask(chat, BREAK)
      await ends(chat, 'withheld', 'cost-limit')
      assert.deepEqual(asked(chat), [])
      assert.equal((await states(chat))['check:retry-tests'], 'failed')
    }
  },
  ...[false, true].map((restarts) => ({
    title: `a run the agent opens itself${restarts ? ' after a restart' : ''} keeps the request’s cost, a message starts a new one`,
    chat: chatOf(REPAIR, { ...priced(1), ownExtension: goesOn(BREAK) }),
    async run(chat) {
      await start(chat)
      if (!restarts) {
        chat.writeAgentFile('go-on')
      }
      await ask(chat, [[bash('true')], [bash('true')]])
      if (restarts) {
        await chat.stop()
        chat.writeAgentFile('go-on')
        await chat.start()
      }
      await ends(chat, 'withheld', 'cost-limit')
      assert.equal((await chat.turns()).at(-1).startedBy, 'agent')
      assert.equal(chat.requests().length, 6)
      assert.deepEqual(asked(chat), [])

      await ask(chat, [[write('broken again')], [CHECK]])
      await ends(chat, 'passed')
      assert.equal(asked(chat).length, 1)
    }
  })),
  ...[
    { limit: 'cost', more: priced(1.5) },
    { limit: 'time', more: { extension: () => buildExtension(HARDLY_ANY_TIME) } }
  ].map(({ limit, more: { extension, ...more } }) => ({
    title: `a correction that reaches the ${limit} limit ends before its next model call`,
    extension,
    chat: chatOf(REPAIR, more),
    async run(chat) {
      await start(chat)
      await ask(chat, BREAK)
      await ends(chat, 'stopped', `${limit}-limit`)
      // The three calls of the request, then the one call that edits the file.
      assert.equal(chat.requests().length, 4)
      assert.equal((await states(chat))['check:retry-tests'], 'stale')
      assert.match((await currentRow(chat)).text, new RegExp(`reached its ${limit} limit\\.$`))
      await chat.send('What is left?')
      assert.equal(chat.requests().length, 5)
    }
  })),
  {
    title: 'a correction that another extension keeps from running blames nobody’s message',
    chat: chatOf(REPAIR, { ownExtension: DECLINES }),
    async run(chat) {
      await start(chat)
      await ask(chat, BREAK)
      await ends(chat, 'not-started', 'not-continued')
      assert.match((await currentRow(chat)).text, /because the agent ended its run without it\.$/)
      assert.deepEqual(asked(chat), [])
    }
  },
  {
    title: 'questions and reports sent twice start one correction',
    chat: chatOf([[CHECK]]),
    extension: () => buildExtension(ASKS_TWICE),
    async run(chat) {
      await start(chat)
      await ask(chat, BREAK)
      await ends(chat, 'failed')
      await chat.send('What went wrong?')
      assert.equal(asked(chat).length, 1)
    }
  },
  {
    title: 'an answer lost with the link is never sent again, and the chat says it can’t tell',
    chat: chatOf(REPAIR),
    extension: () => buildExtension(LOSES_THE_ANSWER),
    async run(chat) {
      await start(chat)
      await ask(chat, BREAK)
      const lost = await ends(chat, 'unknown')
      chat.restartChecks()
      const late = await lateReport(chat)
      assert.deepEqual(late, {
        action: 'finish',
        reason: 'spent',
        remaining: 0,
        operationId: lost.operationId
      })
      await chat.stop()
      await chat.start()
      await chat.send('/load-again', async () => true)
      await chat.send('Are you still there?')
      assert.deepEqual(asked(chat), [])
    }
  },
  {
    title: 'a late report about the same failure shares the allowance, also after a restart',
    chat: chatOf([[CHECK], [bash('sleep 1')]]),
    async run(chat) {
      await start(chat)
      await ask(chat, BREAK, async () => asked(chat).length === 1)
      const during = await lateReport(chat)
      assert.equal(during.action, 'finish')
      await settles(chat)
      const { operationId } = await ends(chat, 'failed')
      assert.equal(during.operationId, operationId)
      const after = await Promise.all([lateReport(chat), lateReport(chat)])
      chat.restartChecks()
      for (const answer of [...after, await lateReport(chat)]) {
        assert.deepEqual([answer.reason, answer.operationId], ['spent', operationId])
      }
      assert.equal(asked(chat).length, 1)
    }
  },
  {
    title: 'a late report that comes first uses the allowance of the run it starts',
    chat: chatOf([[CHECK]]),
    async run(chat) {
      await chat.start()
      await ask(chat, BREAK)
      await settles(chat)
      const answers = await Promise.all([lateReport(chat), lateReport(chat)])
      const [allowed, ...others] = answers.filter(({ action }) => action === 'correct')
      assert.deepEqual(others, [])
      assert.equal(answers.find((answer) => answer !== allowed).reason, 'spent')

      await chat.stop()
      chat.restartChecks()
      await start(chat)
      await chat.send(allowed.message, undefined, allowed.operationId)
      chat.checks().settleCorrection(allowed.operationId, 'started')
      const outcome = await ends(chat, 'failed')
      assert.equal(outcome.operationId, allowed.operationId)
      assert.equal(asked(chat).length, 1)
    }
  },
  {
    title: 'on a version nobody tested the module stays off and says why',
    chat: chatOf(REPAIR, { reportedVersion: '1.99.0' }),
    async run(chat) {
      await start(chat, { ...ON, allowUntested: true })
      await eventually('the note that it is off', async () =>
        (await chat.statusRows()).find((text) =>
          text.startsWith('Check correction is off because Quirky hasn’t tested Pi-Bolt 1.99.0')
        )
      )
      await ask(chat, BREAK)
      await settles(chat)
      assert.deepEqual(asked(chat), [])
      assert.equal((await states(chat))['check:retry-tests'], 'failed')
      assert.equal((await judged(chat)).correction, undefined)
    }
  }
]
