// What each request holds of a project's knowledge as the work moves on, and what the chat says about
// the rest while it waits for a person.

import assert from 'node:assert/strict'
import { currentRow, FILES } from './check-plan-cases.mjs'
import { eventually } from './harness-bridge-host.mjs'
import { agentRequests, received } from './pinned-context-checks.mjs'
import {
  answers,
  ASKS,
  changed,
  knowledgeSent,
  lastReceived,
  LESSON,
  linked,
  ON,
  propose,
  TOOL
} from './project-knowledge-cases.mjs'
import { reusableBytes } from './request-cache.mjs'
import { takes } from './same-named-tool.mjs'
import { blocks } from './told-tool-calls.mjs'
import { openUndoHost } from './turn-undo-host.mjs'

const UNRELATED = 'Rename a heading.'

/** An entry a person adds about one name in the code. */
export const about = (id, symbol) => ({
  kind: 'add',
  id: `kn_about-${id}`,
  entry: {
    kind: 'guidance',
    text: `${symbol} has to stay as it is.`,
    confidence: 'medium',
    scope: { paths: [], symbols: [symbol] }
  }
})
const line = async (chat) => (await chat.agentData('status:quirky:project-knowledge'))?.head
const says = (chat, text) =>
  eventually(`the chat to say "${text}"`, async () => (await chat.statusRows()).includes(text))
const shows = (chat, text) =>
  eventually(`the strip to show ${text}`, async () => (await line(chat)) === text)

/** The check fails on what the agent wrote, or on what the chat began with, where an undo leaves the
 *  checklist nothing to say. */
const undoneFix = (isStart) => ({
  title: `an undo that brings ${isStart ? 'the start' : 'an edit'} back holds what the fix’s check showed`,
  chat: { files: { ...FILES, 'src/retry.js': 'retryImport() // start\n' } },
  async run(chat, { host }) {
    const does = (name, input) => chat.send(JSON.stringify({ name, input }))
    const write = (content) => does('write', { path: 'src/retry.js', content })
    const checks = () => does('bash', { command: 'sh check.sh src/retry.js' })
    const learned = async () => (await chat.knowledge()).entries[0]
    const isHeld = (held) =>
      eventually(`the entry to be ${held ? 'held back' : 'free'}`, async () => {
        return (await learned()).holds.length > 0 === held
      })
    const stillTrue = async () => {
      const { id, revision } = await learned()
      await changed(chat, { kind: 'confirm', id, revision })
    }
    await chat.decide('extension', {
      modules: [...ON.modules, 'check-plan', 'edit-versions'],
      allowUntested: true
    })
    await chat.start()
    const undo = openUndoHost(host, chat)
    const failing = `retryImport() // ${isStart ? 'start' : 'broken'}\n`
    if (!isStart) {
      await write(failing)
    }
    await checks()
    await propose(chat, { check_id: 'retry-tests' })
    const turnId = await undo.play(() => write('retryImport() // fixed\n'))
    await checks()
    await eventually('the check to show it', async () => (await learned()).basis === 'verified')
    await chat.send(ASKS)
    assert.deepEqual(await knowledgeSent(chat), ['verified'])

    const { previewId } = await undo.preview(turnId)
    assert.ok((await undo.press(turnId, previewId)).value.ok)
    await eventually('the checklist to judge the older files', async () => {
      const { items } = (await currentRow(chat)).checklist
      const check = items.find(({ id }) => id === 'check:retry-tests')
      return check?.status === (isStart ? undefined : 'failed')
    })
    const { holds, use } = await learned()
    assert.deepEqual([holds, use], [[{ reason: 'check-failing', checkId: 'retry-tests' }], 'held'])
    await chat.send(ASKS)
    assert.deepEqual(await knowledgeSent(chat), [])

    await write('retryImport() // fixed\n')
    await isHeld(false)
    await chat.send(ASKS)
    assert.deepEqual(await knowledgeSent(chat), ['verified'])

    // A yes counts for the files that were there, not for the ones the check failed on.
    await stillTrue()
    await write(failing)
    await isHeld(true)
    await stillTrue()
    await isHeld(false)
    await chat.send(ASKS)
    assert.deepEqual(await knowledgeSent(chat), ['verified'])
  }
})

export const projectKnowledgeRequestCases = [
  undoneFix(false),
  undoneFix(true),
  (() => {
    let during
    return {
      title: 'a message sent while the agent works brings the knowledge it is about',
      chat: {
        async reply({ body }) {
          const act = during
          during = null
          await act?.()
          return act
            ? { toolCalls: [{ name: 'bash', input: { command: 'true' } }] }
            : { text: blocks(body).at(-1).text === ASKS ? 'answered the later one' : 'answered' }
        }
      },
      async run(chat) {
        await chat.decide('extension', ON)
        await chat.start()
        await changed(chat, about('retry', 'retryImport'))
        during = () => chat.send(ASKS, () => true)
        await chat.send(UNRELATED, async () => (await chat.reply()) === 'answered the later one')
        const [first, ...later] = agentRequests(chat)
        assert.equal(received(first), null)
        const holding = later.filter((body) => blocks(body).some(({ text }) => text === ASKS))
        assert.ok(holding.length > 0)
        for (const body of holding) {
          assert.match(received(body) ?? '', /id="kn_about-retry"/)
        }
        assert.deepEqual(await knowledgeSent(chat), ['approved'])
      }
    }
  })(),
  {
    title: 'the same entries read the same in every request, so a prompt cache keeps the chat',
    async run(chat) {
      const names = ['parseOrders', 'printOrders', 'countOrders']
      await chat.decide('extension', ON)
      await chat.start()
      for (const name of names) {
        await changed(chat, about(name, name))
      }
      await chat.send(`${names.join(' ')} orders have to stay as they are`)
      const all = lastReceived(chat)
      assert.equal((await knowledgeSent(chat)).length, 3)
      // Each fits another one best, and the last fits none.
      for (const topic of [...names.map((name) => `Look at ${name}.`), UNRELATED]) {
        const before = agentRequests(chat).at(-1)
        await chat.send(topic)
        assert.equal(lastReceived(chat), all)
        assert.equal(
          reusableBytes(before, agentRequests(chat).at(-1)),
          reusableBytes(before, before),
          `a cache reads the chat again after "${topic}"`
        )
        assert.equal((await knowledgeSent(chat)).length, 3)
      }
      await changed(chat, { kind: 'reject', id: 'kn_about-printOrders', revision: 1 })
      await chat.send(UNRELATED)
      assert.equal((await knowledgeSent(chat)).length, 2)
      assert.ok(!lastReceived(chat).includes('printOrders'))
    }
  },
  {
    title: 'the chat stops saying that knowledge waits as soon as a person decided about it',
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await changed(chat, linked('kn_from-guide', 'retryImport reads the settings.', 'r1'))
      await propose(chat)
      await says(chat, 'Project knowledge: 2 proposals wait for your review.')
      await shows(chat, 'Knowledge: 2 waiting for your review')
      const requests = chat.requests().length
      await changed(chat, { kind: 'approve', id: 'kn_from-guide', revision: 1 })
      await says(chat, 'Project knowledge: 1 proposal waits for your review.')
      await shows(chat, 'Knowledge: 1 waiting for your review')
      const { entries } = await chat.knowledge()
      const { id, revision } = entries.find(({ text }) => text === LESSON)
      await changed(chat, { kind: 'reject', id, revision })
      await says(chat, 'Project knowledge: nothing to add now.')
      await shows(chat, undefined)
      assert.equal(chat.requests().length, requests)
      assert.ok(!(await chat.statusRows()).some((row) => /hasn’t confirmed/.test(row)))
    }
  },
  {
    title: 'a proposal is told what its check can and can’t do for it',
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      const tells = async (more, said) => {
        await propose(chat, { check_id: 'retry-tests', ...more })
        assert.match(answers(chat), said)
      }
      await tells({}, /approves it or that check fails before a change you make .*edit or write/)
      await tells({ kind: 'guidance', text: 'Retry less.' }, /approves it\. A check can only show/)
      await tells({ paths: [], text: 'Retry later.' }, /approves it\. Without paths/)
      const source = { locator: 'resource:guide', revision: 'r1', label: 'Guide' }
      await tells({ source, text: 'Retry once.' }, /approves it\. What comes from a source/)
      await changed(chat, about('retry', 'retryImport'))
      await tells(
        { supersedes: 'kn_about-retry', text: 'Retry twice.' },
        /approves it\. The person approved the entry it replaces/
      )
    }
  },
  {
    title: 'the chat goes on saying that another tool took the name of project_knowledge',
    chat: { ownExtension: takes(TOOL) },
    async run(chat) {
      const off = `Project knowledge is off: another tool here is already named ${TOOL}`
      await chat.decide('extension', ON)
      await chat.start()
      await changed(chat, linked('kn_from-guide', 'retryImport reads the settings.', 'r1'))
      for (const message of [ASKS, UNRELATED]) {
        await chat.send(message)
        // The row comes with the answer that used to take the line away.
        await says(chat, 'Project knowledge: 1 proposal waits for your review.')
      }
      await chat.send(ASKS)
      assert.equal(await line(chat), off)
    }
  }
]
