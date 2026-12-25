import { setTimeout as delay } from 'node:timers/promises'
import { SESSION } from './chat-host.mjs'
import { endsOnce, texts } from './chat-outcome-checks.mjs'

// A host that ends in the middle of an answer. Its worker writes on for a moment, so what it saves
// goes beyond what the chat was shown, and the next worker writes the whole answer from its start.

const TEXT = 'plan: stream'
const START = 'A long answer that streams slowly. '
const WHOLE = START.repeat(40)
const longest = (chat) => Math.max(0, ...texts(chat, 'assistant').map(({ length }) => length))

/** How far each attempt at an answer that did not finish got, as the worker saved it. */
const savedCutOff = (profile) =>
  profile.database((database) =>
    database
      .prepare('SELECT record FROM entries')
      .all()
      .flatMap(({ record }) => JSON.parse(record).model ?? [])
      .filter(({ stopReason }) => stopReason === 'aborted')
      .map(({ content }) => content.map(({ text }) => text ?? '').join('').length)
  )

const inTheMiddle = (how, after, end) => ({
  name: `host ${how} in the middle of an answer, after ${after} characters`,
  async run(context) {
    const { profile, check, note } = context
    const first = await profile.startHost()
    await first.openChat()
    profile.drillWorkers({ model: { tokensPerSecond: 60 } })
    await first.send(TEXT)
    const shown = longest(
      await first.until((chat) => longest(chat) > after, 'the answer to stream')
    )
    await end(first)
    profile.drillWorkers()
    const next = await profile.startHost()
    const chat = await next.until(
      ({ rows, status }) => status !== 'working' && rows.some(([, text]) => text === WHOLE),
      'the whole answer'
    )
    const [saved] = await savedCutOff(profile)
    note(`Shown ${shown} characters, saved ${saved}`)
    check('the rest of the cut-off answer is not shown', texts(chat, 'assistant').length, 1)
    check(
      'the chat says where it was cut off',
      texts(chat, 'status').filter((text) => text.includes('The whole answer follows')).length,
      1
    )
    // Asked once for the answer, once for all of it again, and once for the last look.
    await endsOnce(context, next, { sent: [TEXT], edits: [], requests: 3 })
  }
})

/** Stopped first, so that its worker surely saves words that nobody was shown. */
const killLate = async (host) => {
  host.signal('SIGSTOP')
  await delay(700)
  await host.kill()
}

const stoppedWithLastWordsLate = {
  name: 'a stopped answer whose last words come after the worker took the stop',
  async run(context) {
    const { profile, check } = context
    const host = await profile.startHost()
    await host.openChat()
    profile.drillWorkers({ model: { tokensPerSecond: 200 }, lastWordsLateMs: 500 })
    await host.send(TEXT)
    const { turns } = await host.until((chat) => longest(chat) > 150, 'the answer to stream')
    const { ok, result } = await host.ask('stop', { session: SESSION, turnId: turns.at(-1).turnId })
    check('the stop was taken', ok && result.ok && result.value.cancelled, true)
    const chat = await host.read()
    check('the turn has ended', chat.turns.at(-1).state, 'interrupted')
    check('the chat has every word that was saved', [longest(chat)], await savedCutOff(profile))
    profile.drillWorkers()
    await endsOnce(context, host, { sent: [TEXT], edits: [], requests: 2 })
  }
}

export const CUT_OFF_ANSWER_CASES = [
  stoppedWithLastWordsLate,
  inTheMiddle('killed', 150, killLate),
  ...[150, 400, 700].map((after) => inTheMiddle('quit', after, (host) => host.quit()))
]
