// When an agent may show a report, chosen by the person and changed in the middle of a chat.

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { inTurn } from './coding-report-checks.mjs'
import {
  ASKS_BEFORE_BASH,
  choose,
  contentOf,
  FINDINGS,
  obeys,
  recordsIn,
  resultText,
  texts,
  viewsOf,
  worked
} from './decision-cases.mjs'
import { buildExtension, eventually } from './harness-bridge-host.mjs'
import { offered } from './present-report-checks.mjs'
import { onRealHost } from './real-session-host.mjs'

const on = (cards) => ({ modules: ['present'], allowUntested: true, ...(cards ? { cards } : {}) })
const RULES = {
  'on-request': 'Call it only when the user asks for a card',
  automatic: 'You may call it without being asked'
}

const steps = (title, ...labels) => ({
  template: 'plan.v1',
  title,
  data: { items: labels.map((label, index) => ({ id: `step-${index + 1}`, label })) }
})
const present = (id, input) => ({ id, name: 'present', input })
const rulesOf = (body) => body.tools.find(({ name }) => name === 'present').description

/** Answers a choice as Quirky's record of it says, and otherwise does what `script` lists. */
const follows = (script) => {
  const plays = inTurn(script)
  return (request) => {
    const last = request.body.messages.slice(-3)
    return last.some((message) => recordsIn({ messages: [message] }).length > 0)
      ? obeys(request)
      : plays(request)
  }
}

async function says(chat, text) {
  const { length: ended } = await chat.ended()
  await chat.post(text)
  await chat.settled(ended + 1)
  return chat.requests().at(-1)
}

const toldAbout = (chat, id) =>
  resultText(
    chat
      .requests()
      .at(-1)
      .messages.flatMap(contentOf)
      .find(({ tool_use_id: call }) => call === id)
  )

const switched = (worktree) => ({
  title: `text only takes reports away at once and leaves an open question to answer, in a ${worktree ? 'worktree' : 'folder'}`,
  worktree,
  reply: follows({ review: [present('review', FINDINGS)] }),
  async run(chat) {
    await chat.decide('extension', on())
    await chat.start()
    await says(chat, 'review')
    assert.ok(rulesOf(chat.requests()[0]).includes(RULES['on-request']))
    const [asked] = await viewsOf(chat)
    assert.equal(asked.interaction.mode, 'form')

    await chat.decide('extension', on('text'))
    assert.ok(!offered(await says(chat, 'hello')))
    assert.equal((await texts(chat, 'assistant')).at(-1), 'answered: hello')
    assert.deepEqual(await viewsOf(chat), [asked])
    await chat.restartPiBolt()
    assert.ok(!offered(await says(chat, 'hello again')))
    const { length: ended } = await chat.ended()
    assert.equal((await chat.reply(choose(asked, 'r-1', 'r-3'))).ok, true)
    await chat.settled(ended + 1)
    assert.deepEqual(worked(chat), ['r-1', 'r-3'])
    assert.equal(recordsIn(chat.requests().at(-1)).length, 1)

    await chat.decide('extension', on('automatic'))
    assert.ok(rulesOf(await says(chat, 'and now?')).includes(RULES.automatic))
    await chat.decide('extension', on('on-request'))
    const back = rulesOf(await says(chat, 'back'))
    assert.ok(back.includes(RULES['on-request']) && !back.includes(RULES.automatic))
    assert.equal((await viewsOf(chat)).length, 1)
  }
})

/** The plugin from before the choice existed, and a Quirky from before it. */
const OLD_PLUGIN = `
import { Socket } from 'node:net'
import extension from './pi-bolt'
const { write } = Socket.prototype
Socket.prototype.write = function (chunk, ...rest) {
  return write.call(this, String(chunk).replace('"settings":true', '"unheardOf":true'), ...rest)
}
export default extension
`
const OLD_QUIRKY = `
import { Socket } from 'node:net'
import extension from './pi-bolt'
const { on } = Socket.prototype
Socket.prototype.on = function (name, listener) {
  return on.call(this, name, name !== 'data' ? listener : (chunk) =>
    listener(String(chunk).replaceAll('"settings":{', '"unheardOf":{')))
}
export default extension
`

export const cardModeCases = [
  switched(false),
  switched(true),
  {
    title: 'automatic shows one report for a request, revises it, and starts anew with the next',
    reply: follows({
      plan: [
        present('first', steps('Move the cache', 'Add the table')),
        present('update', steps('Move the cache', 'Add the table', 'Copy the rows')),
        present('other', steps('Another plan', 'Something else')),
        present('progress', { template: 'progress.v1', title: 'Moving' })
      ],
      'plan again': [present('again', steps('Another plan', 'Something else'))],
      'show both': [
        present('one', steps('One', 'A step')),
        present('two', steps('Two', 'Another step'))
      ]
    }),
    async run(chat) {
      await chat.decide('extension', on('automatic'))
      await chat.start()
      await says(chat, 'plan')
      const [card, ...others] = await viewsOf(chat)
      assert.deepEqual(others, [])
      assert.deepEqual([card.title, card.version], ['Move the cache', 2])
      assert.match(card.spec.head, /Copy the rows/)
      assert.match(toldAbout(chat, 'update'), /"version":2/)
      for (const id of ['other', 'progress']) {
        assert.match(toldAbout(chat, id), /already has a card, "Move the cache".*ordinary text/)
      }
      await says(chat, 'plan again')
      assert.deepEqual(
        (await viewsOf(chat)).map(({ title }) => title),
        ['Move the cache', 'Another plan']
      )
      // Asked for, so none is refused.
      await chat.decide('extension', on('on-request'))
      await says(chat, 'show both')
      assert.equal((await viewsOf(chat)).length, 4)
    }
  },
  {
    title: 'reports by themselves neither hide nor delay a permission prompt',
    ownExtension: ASKS_BEFORE_BASH,
    reply: follows({
      work: [
        present('first', steps('Clean up', 'Delete the folder')),
        present('second', steps('Something else', 'A step')),
        { id: 'shell', name: 'bash', input: { command: 'echo ran > ran' } }
      ]
    }),
    async run(chat) {
      await chat.decide('extension', on('automatic'))
      await chat.start()
      await chat.post('work')
      const prompt = () =>
        eventually('the permission prompt', async () =>
          (await chat.rows()).find(({ body }) => body.kind === 'approval')
        )
      await prompt()
      assert.equal((await viewsOf(chat)).length, 1)
      await chat.decide('extension', on('text'))
      const waiting = await prompt()
      assert.equal(waiting.body.resolution.state, 'pending')
      assert.ok(!existsSync(path.join(chat.project, 'ran')))
      await chat.answerApproval(waiting, 'no')
      await chat.settled(1)
      assert.ok(!existsSync(path.join(chat.project, 'ran')))
      assert.match(toldAbout(chat, 'shell'), /The user said no/)
      assert.ok(!offered(chat.requests().at(-1)))
    }
  },
  {
    title: 'a plugin from before the choice loses the tool in text only and keeps it otherwise',
    extension: () => buildExtension(OLD_PLUGIN),
    reply: follows({}),
    async run(chat) {
      await chat.decide('extension', on('text'))
      await chat.start()
      assert.ok(!offered(await says(chat, 'hello')))
      await chat.decide('extension', on('automatic'))
      assert.ok(offered(await says(chat, 'hello again')))
      await chat.decide('extension', on('text'))
      assert.ok(!offered(await says(chat, 'and again')))
    }
  },
  {
    title: 'a Quirky from before the choice has reports shown on request',
    extension: () => buildExtension(OLD_QUIRKY),
    reply: follows({}),
    async run(chat) {
      await chat.decide('extension', on())
      await chat.start()
      assert.ok(rulesOf(await says(chat, 'hello')).includes(RULES['on-request']))
    }
  }
].map((each) => ({ openWith: onRealHost(), ...each }))
