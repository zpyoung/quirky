// The cards Quirky keeps current, on the real program: the agent opens one, and from there on it
// changes with the chat's own records and without a word from the agent.

import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { FILES } from './check-plan-cases.mjs'
import { inTurn } from './coding-report-checks.mjs'
import { eventually } from './harness-bridge-host.mjs'
import { answers, leftNothing, receiptIn, texts, told, views } from './present-report-checks.mjs'

const ON = { modules: ['check-plan', 'present'], allowUntested: true }
export const PROGRESS = { template: 'progress.v1', title: 'Fixing the retry' }
const shows = (input, id) => ({ id, name: 'present', input })
const writes = (content) => ({ name: 'write', input: { path: 'src/retry.js', content } })
const bash = { name: 'bash', input: { command: 'sh check.sh src/retry.js' } }
/** Longer than a card waits for its next revision. */
const think = { name: 'bash', input: { command: 'sleep 1.5' } }

/** One more extension of the user's, whose command asks the agent for something. */
const STARTS_THE_AGENT = `
export default (pi) => pi.registerCommand('start-over', {
  description: '', handler: async () => pi.sendUserMessage('something else')
})
`

const said = (view) => view.spec.head
const cards = async (chat) => views(await chat.rows())
/** The text above a card, which phones show in its place. */
const summaryOf = async (chat, { viewId }) =>
  texts(
    (await chat.rows()).filter(({ itemId }) => itemId.endsWith(`visual-summary%3A${viewId}`)),
    'assistant'
  )[0]

const cardSays = (chat, ...words) =>
  eventually(`a card saying ${words.join(', ')}`, async () => {
    const [view] = (await cards(chat)).slice(-1)
    const text = view && (await summaryOf(chat, view))
    return view && words.every((word) => said(view).includes(word) && text.includes(word)) && view
  })

/**
 * Reads the newest card until told to stop: what each revision said, and the times it was written
 * between. It is newer than the start of the last read without it, and older than the read with it.
 */
function watchCard(chat) {
  const seen = []
  let watching = true
  let notBefore = performance.now()
  const done = (async () => {
    while (watching) {
      const asked = performance.now()
      const view = (await cards(chat)).at(-1)
      if (view && view.version !== seen.at(-1)?.version) {
        const { version } = view
        seen.push({ version, notBefore, notAfter: performance.now(), text: said(view) })
      }
      notBefore = asked
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  })()
  return async () => {
    watching = false
    await done
    return seen
  }
}

/** Two writes a second at most. A slow read widens the times it saw, so only a real rush fails. */
function assertPaced(seen) {
  seen.forEach(({ version, notAfter }, index) => {
    const before = seen[index - 1]
    if (before) {
      assert.equal(version, before.version + 1, 'every revision was seen')
      const apart = notAfter - before.notBefore
      assert.ok(apart > 450, `revision ${version} came at most ${apart} ms after`)
    }
  })
}

export const delegated = (id, state, more = {}) => ({
  kind: 'message',
  role: 'assistant',
  blocks: [
    { type: 'text', text: `Kicked off subagent ${id}` },
    { type: 'subagent', id, label: `Helper ${id}`, groupId: 'turn', startedAt: 1, state, ...more }
  ]
})

const BACKGROUND = { working: 'working', completed: 'done', failed: 'blocked', stopped: 'idle' }
/** The same work as a background agent's row. */
const inBackground = (id, state, more = {}) => ({
  kind: 'message',
  role: 'system',
  blocks: [
    { type: 'text', text: `Started background agent ${id}` },
    {
      type: 'background-task',
      taskId: id,
      kind: 'agent',
      label: `Helper ${id}`,
      startedAt: 1,
      state: BACKGROUND[state],
      ...more
    }
  ]
})

/** Longer than a card waits for its next revision, so one that is due has been written. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 700))

const followsTheWork = (worktree) => ({
  title: `one progress card follows a request to its end without another word, in a ${worktree ? 'worktree' : 'folder'}`,
  worktree,
  chat: { files: FILES },
  reply: inTurn({
    'fix it': [writes('broken\n'), shows(PROGRESS, 'card'), bash, think, writes('fixed\n'), bash]
  }),
  async run(chat, { host, released }) {
    await chat.decide('extension', ON)
    await chat.start()
    const stop = watchCard(chat)
    await answers(chat, 'fix it')
    await cardSays(chat, 'The agent finished its run', 'Checks: 1 of 2 passed, 1 not verified')
    const seen = await stop()
    assertPaced(seen)
    assert.match(seen[0].text, /The agent is working\. Checks: 0 of 2 passed/)
    assert.ok(seen.some(({ text }) => text.includes('0 of 2 passed, 1 failed')))

    const rows = await chat.rows()
    const [view, ...others] = views(rows)
    assert.equal(others.length, 0)
    const { viewId, template } = receiptIn(told(chat, 'card'))
    assert.deepEqual([viewId, template], [view.viewId, 'progress.v1'])
    assert.match(told(chat, 'card').text, /Quirky keeps it current from here/)
    assert.match(said(view), /Retry tests.*passed for the files at \w+, recorded by Quirky/)
    // Six calls and the answer: nothing asked the model for the card.
    assert.equal(chat.requests().length, 7)
    assert.equal((await chat.turns()).length, 1)
    const onPhone = JSON.stringify(host.projectStructuredItemsToNativeChat(rows))
    assert.ok(onPhone.includes('Checks: 1 of 2 passed, 1 not verified'))
    assert.ok(onPhone.includes(`Visual: ${PROGRESS.title}. Open on desktop.`))
    rows.forEach((row) => released.AgentJournalRenderItemSchema.parse(row))

    await answers(chat, 'something else')
    const ended = await cardSays(chat, 'ended when you sent another message')
    writeFileSync(path.join(chat.project, 'src/retry.js'), 'edited by hand\n')
    await answers(chat, 'and more')
    await eventually('the checks to go stale', async () =>
      (await chat.checks().checklist()).items.some(({ status }) => status === 'stale')
    )
    await settle()
    assert.deepEqual((await cards(chat)).at(-1), ended)
  }
})

export const evidenceCardCases = [
  followsTheWork(false),
  followsTheWork(true),
  {
    title: 'a burst of 100 records brings one card to its end, and a restart leaves it there',
    reply: inTurn({ track: [shows(PROGRESS, 'card')] }),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await answers(chat, 'track')
      const first = await cardSays(chat, 'The agent finished its run')
      const before = { requests: chat.requests().length, turns: await chat.turns() }
      const endings = ['completed', 'completed', 'failed', 'stopped']
      const records = Array.from({ length: 92 }, (_, at) => {
        // Every fourth record is the one before it again.
        const step = at % 4 === 3 ? at - 1 : at
        return [`helper-${step % 4}`, 'working', { tokens: step }]
      })
      records.push(
        ...endings.map((state, at) => [`helper-${at}`, state, { tokens: 1000, settledAt: 2 }]),
        // What was true before the end, told after it.
        ...endings.map((_state, at) => [`helper-${at}`, 'working', { tokens: 500 }])
      )
      assert.equal(records.length, 100)
      const stop = watchCard(chat)
      const start = performance.now()
      const row = (id, state, more) =>
        chat.append(id, (/[13]$/.test(id) ? inBackground : delegated)(id, state, more))
      for (const record of records) {
        await row(...record)
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const took = performance.now() - start
      const last = await cardSays(chat, 'Delegated work: 2 of 4 finished, 1 failed, 1 canceled')
      await settle()
      const seen = await stop()
      assertPaced(seen)
      const written = last.version - first.version
      assert.ok(written >= 2 && written <= Math.ceil(took / 500) + 1, `${written} in ${took} ms`)
      const all = await cards(chat)
      assert.deepEqual(all, [last])
      assert.equal(last.viewId, first.viewId)
      assert.equal(chat.requests().length, before.requests)
      assert.deepEqual(await chat.turns(), before.turns)

      // The rows end on what came late, and a new host has only the rows.
      chat.restartChecks()
      await row('helper-1', 'working', { tokens: 600 })
      await settle()
      assert.deepEqual(await cards(chat), [last])
      await row('helper-1', 'working', { startedAt: 3 })
      await cardSays(chat, 'Delegated work: 1 of 4 finished, 1 failed, 1 running, 1 canceled')
    }
  },
  {
    title: 'a benchmark shown again under its title updates its card and marks stale checks',
    chat: { files: FILES },
    reply: inTurn({
      measure: [
        writes('fixed\n'),
        bash,
        shows(benchmark(undefined), 'before'),
        shows(benchmark(120), 'after')
      ]
    }),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await answers(chat, 'measure')
      const card = await cardSays(chat, '120 ms', 'passed for the files at')
      assert.equal((await cards(chat)).length, 1)
      const receipts = ['before', 'after'].map((id) => receiptIn(told(chat, id)))
      assert.equal(receipts[0].viewId, receipts[1].viewId)
      assert.ok(receipts[1].version > receipts[0].version)
      assert.doesNotMatch(said(card), /Out of date/)

      // The files change while Quirky is closed, and it starts again.
      writeFileSync(path.join(chat.project, 'src/retry.js'), 'edited by hand\n')
      chat.restartChecks()
      const stale = await cardSays(chat, 'Out of date: a check named here', '120 ms')
      assert.equal(stale.viewId, card.viewId)
    }
  },
  {
    title: 'a restarted Quirky goes on with its own card and leaves another chat’s alone',
    chat: { files: FILES },
    reply: inTurn({ track: [shows(PROGRESS, 'card')] }),
    async run(chat, { openAnother }) {
      const other = await openAnother({ sessionId: 'another-session' })
      for (const each of [chat, other]) {
        await each.decide('extension', ON)
        await each.start()
        await answers(each, 'track')
        await cardSays(each, 'The agent finished its run')
      }
      const [untouched] = await cards(other)
      await chat.append('helper', delegated('helper', 'working'))
      const working = await cardSays(chat, '1 running')
      chat.restartChecks()
      await chat.append('helper', delegated('helper', 'stopped', { settledAt: 2 }))
      const canceled = await cardSays(chat, '1 canceled')
      assert.equal(canceled.viewId, working.viewId)
      assert.ok(canceled.version > working.version)
      assert.deepEqual(await cards(other), [untouched])
      assert.notEqual(untouched.viewId, working.viewId)
    }
  },
  {
    title: 'a card that ended with its request says the same after a restart',
    reply: inTurn({ track: [shows(PROGRESS, 'card')] }),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await answers(chat, 'track')
      await chat.append('helper', delegated('helper', 'working'))
      await cardSays(chat, '1 running')
      await answers(chat, 'something else')
      const ended = await cardSays(chat, '1 unavailable', 'ended when you sent another message')
      const text = await summaryOf(chat, ended)
      await chat.append('helper', delegated('helper', 'completed', { settledAt: 2 }))
      chat.restartChecks()
      await settle()
      assert.deepEqual(await cards(chat), [ended])
      assert.equal(await summaryOf(chat, ended), text)
    }
  },
  {
    title: 'a command leaves the card of the request alone unless it starts the agent',
    chat: { ownExtension: STARTS_THE_AGENT, keepRecentTokens: 1 },
    reply: inTurn({ track: [shows(PROGRESS, 'card')] }),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await answers(chat, 'track')
      await chat.append('helper', delegated('helper', 'working'))
      const running = await cardSays(chat, '1 running')
      const { length: requests } = chat.requests()
      await chat.send('/load-again')
      await settle()
      assert.deepEqual(await cards(chat), [running])
      chat.restartChecks()
      await chat.append('helper', delegated('helper', 'working', { tokens: 5 }))
      await chat.append('other', delegated('other', 'completed', { settledAt: 2 }))
      await cardSays(chat, 'Delegated work: 1 of 2 finished, 1 running')
      assert.equal(chat.requests().length, requests)
      const after = (await cards(chat)).at(-1)
      await chat.compact()
      await settle()
      assert.deepEqual(await cards(chat), [after])

      const { length: before } = chat.requests()
      await chat.send('/start-over', () => chat.requests().length > before)
      await cardSays(chat, '1 unavailable', 'ended when you sent another message')
    }
  },
  {
    title: 'a card ends when the person turns reports off, and stays ended when they are back on',
    reply: inTurn({ track: [shows(PROGRESS, 'card')], again: [shows(PROGRESS, 'second')] }),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await answers(chat, 'track')
      await chat.append('helper', delegated('helper', 'working'))
      await cardSays(chat, '1 running')
      await chat.decide('extension', { modules: ['check-plan'], allowUntested: true })
      const ended = await cardSays(chat, '1 unavailable', 'ended when Reports was turned off')
      await chat.append('helper', delegated('helper', 'completed', { settledAt: 2 }))
      await settle()
      assert.deepEqual(await cards(chat), [ended])
      await chat.decide('extension', ON)
      chat.restartChecks()
      await chat.append('helper', delegated('helper', 'failed', { settledAt: 3 }))
      await settle()
      assert.deepEqual(await cards(chat), [ended])
      await answers(chat, 'again')
      const [old, fresh] = await cards(chat)
      assert.deepEqual(old, ended)
      assert.match(said(fresh), /kept current until your next message/)
    }
  },
  {
    title: 'a card the person closed stays closed, and its text gets the last word',
    reply: inTurn({ track: [shows(PROGRESS, 'card')], again: [shows(PROGRESS, 'second')] }),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await answers(chat, 'track')
      await chat.append('helper', delegated('helper', 'working'))
      const card = await cardSays(chat, '1 running')
      const closed = { ...card, version: card.version + 1, closed: true }
      await chat.append(`visual:${card.viewId}`, closed)
      await chat.append('helper', delegated('helper', 'completed', { settledAt: 2 }))
      await eventually('the last version of the text', async () =>
        (await summaryOf(chat, card)).includes('Delegated work: 1 of 1 finished')
      )
      assert.deepEqual(await cards(chat), [closed])
      // A new request has a card of its own.
      await answers(chat, 'again')
      const [old, fresh] = await cards(chat)
      assert.deepEqual(old, closed)
      assert.notEqual(fresh.viewId, old.viewId)
    }
  },
  {
    title: 'without a host that can show views a progress card becomes an ordinary answer',
    chat: { showsViews: false },
    reply: inTurn({ track: [shows(PROGRESS, 'card')] }),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await answers(chat, 'track')
      assert.match(told(chat, 'card').text, /ordinary text instead/)
      await leftNothing(chat)
    }
  },
  {
    title: 'a progress card takes nothing from the agent but its title',
    reply: inTurn({
      track: [
        shows({ ...PROGRESS, summary: 'All tests pass.' }, 'summary'),
        shows({ ...PROGRESS, data: { items: [] } }, 'data')
      ]
    }),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await answers(chat, 'track')
      for (const field of ['summary', 'data']) {
        assert.match(told(chat, field).text, new RegExp(`${field}: is filled in by Quirky`))
      }
      await leftNothing(chat)
    }
  }
]

export function benchmark(value) {
  return {
    template: 'benchmark.v1',
    title: 'Retry latency',
    data: {
      items: [
        { id: 'p95', label: 'Slowest calls', baseline: 200, value, unit: 'ms', kind: 'observed' }
      ],
      checks: [{ id: 'retry-tests' }]
    }
  }
}
