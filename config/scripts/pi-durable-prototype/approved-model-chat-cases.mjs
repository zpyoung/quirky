import { copyFileSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { eventually, SESSION } from './chat-host.mjs'
import { has, repeated, said, texts } from './chat-outcome-checks.mjs'
import { openStandInProvider } from './stand-in-provider.mjs'

// A chat that uses an approved model, which only a person's word lets go on by itself. The model is
// a stand-in on loopback.

const MODEL = 'custom/stand-in-model'
const WAIT_SECONDS = 6
/** A little longer than the host leaves between two looks at saved work. */
const NEXT_LOOK_MS = 75_000

const waitsOnce = ({ hasToolResult }) =>
  hasToolResult
    ? { text: 'The wait is over.' }
    : { tool: { name: 'wait', input: { seconds: WAIT_SECONDS } } }

const withModel = (name, answer, run) => ({
  name,
  async run(context) {
    const provider = await openStandInProvider(answer)
    const approve = (host, unattended) =>
      host.ask('approveModel', {
        provider: 'custom',
        model: 'stand-in-model',
        protocol: 'messages',
        endpoint: provider.url,
        billing: 'flat',
        efforts: [],
        contextWindow: 100_000,
        maxOutputTokens: 4_096,
        unattended
      })
    try {
      await run({ ...context, provider, approve })
    } finally {
      await provider.close()
    }
  }
})

const openChat = async ({ profile, approve }, unattended) => {
  const host = await profile.startHost()
  await host.openChat()
  await approve(host, unattended)
  await host.ask('chooseModel', { session: SESSION, model: MODEL })
  return host
}

/** A chat whose worker has ended, with a wait that is over in a few seconds. */
const openRestingChat = async (context) => {
  const { profile, check } = context
  const host = await openChat(context, true)
  await host.send('wait a little')
  await eventually(
    profile.schedule,
    (schedule) => schedule?.state === 'waiting',
    'the wait to be saved'
  )
  await profile.restWorker(host)
  check('the chat rests', has(await host.read(), 'The agent is waiting until'), true)
  return host
}

const withdrawn = withModel(
  'a model is withdrawn while its chat waits',
  waitsOnce,
  async (context) => {
    const { profile, check, provider, approve } = context
    const host = await openRestingChat(context)
    const { pid } = await profile.workerProcess()
    await host.ask('removeModel', { model: MODEL })
    await delay((WAIT_SECONDS + 4) * 1_000)
    check('no worker was started', (await profile.workerProcess()).pid, pid)
    check('the work is still saved', (await profile.schedule()).state, 'waiting')
    check('the model was not asked', provider.requests.length, 1)

    await approve(host, true)
    const chat = await host.until(
      (now) => has(now, 'The wait is over.'),
      'the work to go on once the model is approved again',
      NEXT_LOOK_MS
    )
    check('it ended as asked', chat.turns.at(-1).outcome, 'success')
    check('with one more request', provider.requests.length, 2)
  }
)

/** A second chat in the same host, which answers from the practice model and rests as well. */
const restAndWakePracticeChat = async (host) => {
  const session = 'session-practice'
  const read = () => host.ask('read', { session })
  await host.ask('create', { session, worktree: await host.ask('createWorkspace') })
  await host.ask('send', { session, text: 'plan: wait:4' })
  await eventually(read, (chat) => has(chat, 'wait running'), 'the practice chat to wait')
  await eventually(
    async () => {
      await host.ask('sweepIdle')
      return read()
    },
    (chat) => chat?.worker === null && has(chat, 'The agent is waiting until'),
    'the practice chat to rest'
  )
  return eventually(read, (chat) => said(chat, 1), 'the practice chat to go on by itself')
}

const unreadable = withModel(
  'the spending record cannot be read while a chat waits, then can',
  waitsOnce,
  async (context) => {
    const { profile, check, provider } = context
    const host = await openRestingChat(context)
    const record = profile.spendingRecord()
    copyFileSync(record, `${record}.kept`)
    writeFileSync(record, 'not a database '.repeat(500))
    const words = "can't read its spending record"
    await host.until((now) => has(now, words), 'the chat to say so')
    const practice = await restAndWakePracticeChat(host)
    check('a practice chat goes on, and says nothing of it', has(practice, words), false)
    check('the work is still saved', (await profile.schedule()).state, 'waiting')
    check('the model was not asked', provider.requests.length, 1)

    for (const suffix of ['', '-wal', '-shm']) {
      rmSync(`${record}${suffix}`, { force: true })
    }
    copyFileSync(`${record}.kept`, record)
    const chat = await host.until(
      (now) => has(now, 'The wait is over.'),
      'the work to go on by itself',
      NEXT_LOOK_MS
    )
    check(
      'the chat said it once',
      texts(chat, 'status').filter((text) => text.includes(words)).length,
      1
    )
    check('with one more request', provider.requests.length, 2)
  }
)

const HALF = 'Half of an answer'
const cutThenAsked = (how, end) =>
  withModel(
    `${how} in the middle of a model's answer, and a person writes`,
    ({ prompt }) => (prompt === 'hello' ? { text: HALF, hang: true } : { text: 'Real words.' }),
    async (context) => {
      const { profile, check, provider } = context
      let host = await openChat(context, false)
      await host.send('hello', 'first', true)
      await host.until((chat) => has(chat, HALF), 'half of the answer')
      host = await end(host, profile)
      await host.until((chat) => chat.status !== 'working', 'the chat to settle')
      await host.send('and?', 'second', true)
      const chat = await host.until(
        (now) => has(now, 'Real words.') && now.status !== 'working',
        'the answer to the person'
      )
      check('no answer is shown twice', repeated(texts(chat, 'assistant')), [])
      check('what there was of the first one stays', has(chat, HALF), true)
      check(
        'the chat says that the first message has to be sent again',
        has(chat, 'Send the message again to go on'),
        true
      )
      check(
        'the model was asked once for each',
        provider.requests.map(({ prompt }) => prompt),
        ['hello', 'and?']
      )
    }
  )

const startAgain = async (profile) => {
  const host = await profile.startHost()
  await host.connect()
  return host
}

export const APPROVED_MODEL_CHAT_CASES = [
  withdrawn,
  unreadable,
  cutThenAsked('host quit', async (host, profile) => {
    await host.quit()
    return startAgain(profile)
  }),
  cutThenAsked('host killed', async (host, profile) => {
    await host.kill()
    return startAgain(profile)
  }),
  cutThenAsked('worker killed', async (host, profile) => {
    await profile.endWorker()
    return host
  })
]
