// A chat that is started fresh while specialists work for it: none of them goes on, and the new chat
// takes over what they used but nothing they said.

import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { CALLERS } from './chat-server.mjs'
import { isAlive, isTask, playPlan, saidTo, says } from './delegating-chat.mjs'
import { delegates, STALLS, task } from './delegation-cases.mjs'
import {
  answers,
  EDITED,
  FILES,
  firstRequestOf,
  holds,
  lacks,
  linksOf,
  OLD,
  preview,
  REQUEST,
  start,
  write
} from './fresh-start-cases.mjs'
import { eventually } from './harness-bridge-host.mjs'

const FOUND = 'FOUND-BY-A-SPECIALIST'
const modules = ['check-plan', 'delegation']
const reply = (rules) => (request) =>
  isTask(request.body) ? playPlan(request) : answers(rules)(request)
const handsOut = (tasks, more) => delegates(tasks, more).toolCalls
const never = (kind, title) => task(kind, title, [STALLS])

const cardsOf = async (chat, sessionId = OLD) =>
  (await chat.rows(sessionId)).flatMap(({ body }) => (body.kind === 'peer-card' ? [body] : []))
const changesOf = async (chat, sessionId) =>
  (await chat.rows(sessionId)).flatMap(({ body }) => (body.kind === 'turn-changes' ? [body] : []))
const working = (chat, title) =>
  eventually(`${title} to work`, async () => {
    const card = (await cardsOf(chat)).find(({ peer }) => peer.name.endsWith(title))
    const isAsked = chat.requests.some(
      ({ body }) => isTask(body) && saidTo(body).join().includes(`“${title}”`)
    )
    const pid =
      card?.state === 'running' && isAsked ? (await chat.record(card.peerSessionId))?.pid : null
    return pid ? { ...card, pid } : null
  })
const keptCopies = (chat) => {
  const folder = path.join(path.dirname(chat.project), 'state', 'delegated-tasks')
  return readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) =>
    entry.isFile()
  )
}

const inTheBackground = {
  title:
    'specialists that work in the background end with their chat, and the new one hears none of it',
  files: FILES,
  git: true,
  modules,
  reply: reply([
    ['What did you find', ['Nothing yet.']],
    ['Look at the timer', ['The new worker’s own answer.']],
    [
      'Change it yourself',
      [
        [write('broken')],
        handsOut([task('investigate', 'Answers too', [says(FOUND)])], { background: true }),
        'Changed.'
      ]
    ],
    [
      'Fix the retries in',
      [
        handsOut([task('investigate', 'Answers', [says(FOUND)]), never('edit', 'Edits for ever')], {
          background: true
        }),
        'They are on it.'
      ]
    ]
  ]),
  async run(chat) {
    await chat.create(OLD, REQUEST)
    await chat.settled(OLD, 1)
    const { pid, peerSessionId } = await working(chat, 'Edits for ever')
    const answers = (count) =>
      eventually(`${count} answers`, async () => {
        const answered = (await cardsOf(chat)).filter(({ state }) => state === 'replied')
        return answered.length === count
      })
    await answers(1)
    await chat.post(OLD, 'Change it yourself.')
    await chat.settled(OLD, 2)
    await answers(2)
    // A specialist that edits its own copy is nobody the chat shares its files with.
    const changes = await eventually('what the turn changed', async () =>
      (await changesOf(chat, OLD)).find(({ files }) => files.some(({ path: at }) => at === EDITED))
    )
    assert.deepEqual(changes.review.otherWriters, [])

    assert.deepEqual(await preview(chat, peerSessionId), { ok: false, reason: 'unsupported' })
    const shown = await preview(chat)
    assert.equal(shown.isWorking, true)
    assert.equal(shown.left.find(({ kind }) => kind === 'specialist-answers')?.count, 2)
    lacks(shown, FOUND)

    const before = chat.requests.length
    const { sessionId } = await start(chat, shown.previewId, { note: 'Look at the timer first.' })
    assert.equal(isAlive(pid), false)
    const first = await firstRequestOf(chat, before)
    holds(first, 'Fix the retries in', 'It handed 1 task to specialists, and 1 answered.')
    lacks(first, FOUND, 'Edits for ever')
    await chat.settled(sessionId, 1)

    const cards = await cardsOf(chat)
    const stopped = cards.find(({ peer }) => peer.name.endsWith('Edits for ever'))
    assert.equal(stopped.failure.reason, 'stopped')
    assert.deepEqual(await cardsOf(chat, sessionId), [])
    assert.deepEqual(await changesOf(chat, peerSessionId), [])
    assert.deepEqual(keptCopies(chat), [])
    // The results were owed to a request that goes on elsewhere, so nobody is told them now.
    await chat.post(OLD, 'What did you find?')
    await chat.settled(OLD, 3)
    lacks(chat.requests.at(-1).body, FOUND)
    assert.deepEqual(await linksOf(chat), [sessionId])
  }
}

const whileItWaits = {
  title: 'specialists a chat waits for end with it, and the consults they used stay used',
  files: FILES,
  modules,
  reply: reply([
    [
      'Hand it out again',
      [
        handsOut(['Third', 'Fourth'].map((title) => task('investigate', title, [says('Seen.')]))),
        'Done.'
      ]
    ],
    [
      'Fix the retries in',
      [handsOut([never('investigate', 'First'), never('investigate', 'Second')]), 'Done.']
    ]
  ]),
  async run(chat) {
    await chat.create(OLD, REQUEST)
    const pids = [(await working(chat, 'First')).pid, (await working(chat, 'Second')).pid]
    const shown = await preview(chat, OLD, CALLERS.phone)
    assert.equal(shown.isWorking, true)
    const press = {
      id: chat.newOperationId(),
      as: CALLERS.phone,
      note: 'Hand it out again.'
    }
    const { sessionId } = await start(chat, shown.previewId, press)
    assert.deepEqual(pids.map(isAlive), [false, false])
    const again = await start(chat, shown.previewId, press)
    assert.deepEqual([again.sessionId, again.existing], [sessionId, true])

    const question = await eventually('the question', async () =>
      (await chat.rows(sessionId)).find(
        ({ body }) => body.kind === 'question' && body.resolution.state === 'pending'
      )
    )
    assert.match(question.body.question, /has used 2 of 3 consults/)
    assert.deepEqual(await cardsOf(chat, sessionId), [])
    for (const { state, failure } of await cardsOf(chat)) {
      assert.notEqual(state, 'running')
      assert.equal(failure.reason, 'stopped')
    }
    assert.equal((await preview(chat)).startedAs, sessionId)
  }
}

export const freshStartDelegationCases = [inTheBackground, whileItWaits]
