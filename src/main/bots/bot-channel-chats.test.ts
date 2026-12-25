import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { InboxItemInput } from '../../shared/avatar/avatar-types'
import { AskAnswerParams } from '../../shared/rpc-contract/ask-params'
import { inboxItemSchema } from '../../shared/avatar/avatar-schema'
import { validateAskAnswerSubmission } from '../../shared/fork-ask-question-tool/ask-answer-validation'
import { BOT_CHAT_IDLE_MS, BOT_ITEM_TURN_CAP } from '../../shared/bots/bot-limits'
import type { BotDefinition } from '../../shared/bots/bot-types'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secret-store'
import { AvatarDatabase } from '../avatar/avatar-database'
import { AvatarRuleStore } from '../avatar/avatar-rule-store'
import { askHoldKey, askOfferInput } from '../avatar/avatar-offer-inputs'
import { createAvatarStores } from '../avatar/avatar-stores'
import { AskDb } from '../fork-ask-question-tool/ask-db'
import { AskRegistry } from '../fork-ask-question-tool/ask-registry'
import { BotGmailService } from './channels/gmail-service'
import { BotChannelVault } from './bot-channel-vault'
import { SlackClient } from './channels/slack'
import { BotSlackService } from './channels/slack-service'
import { BotDatabase } from './bot-database'
import { BotRuntime } from './bot-runtime'
import { BotStore } from './bot-store'
import type { BotChannelDelivery } from './bot-trigger-queue'
import { BotVerbRunner } from './bot-verb-runner'
import { BotWorkerAsks } from './bot-worker-asks'

const bot: BotDefinition = {
  id: 'bot-shepherd',
  name: 'Shepherd',
  instructions: 'Track release chores.',
  channels: ['home'],
  schedule: null,
  template: null,
  model: null,
  paused: false,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null
}
const message: BotChannelDelivery = {
  botId: bot.id,
  kind: 'slack',
  bindingId: 'eng-binding',
  threadId: 'thread1',
  eventId: 'event1',
  title: 'Slack thread',
  sender: 'U_DEV',
  text: ' release branches are cut on Thursdays  ',
  owner: false
}

let path: string
let database: BotDatabase
let store: BotStore
let runtime: BotRuntime
let prompts: string[]
let sent: string[]
let closed: string[]
let now: number
let busySession: string | null
let refuseLaunch: boolean
let purged: string[]
let failPurge: boolean
let log: { botId: string; body: Record<string, unknown> }[]
let slack: BotSlackService | undefined

beforeEach(async () => {
  path = await mkdtemp(join(tmpdir(), 'quirky-bot-channel-'))
  database = new BotDatabase(':memory:')
  store = new BotStore(database)
  store.saveBot(bot)
  prompts = []
  sent = []
  closed = []
  now = Date.now()
  busySession = null
  refuseLaunch = false
  purged = []
  failPurge = false
  log = []
  slack = undefined
  let session = 0
  const launched = new Set<string>()
  runtime = new BotRuntime({
    store,
    now: () => now,
    launcher: {
      ensureHome: async () => ({
        folderWorkspaceId: 'home',
        workspaceKey: 'folder:home',
        folderPath: path
      }),
      mintSessionId: () => `session-${++session}`,
      launch: async ({ prompt, sessionId }) => {
        if (refuseLaunch) {
          throw new Error('Claude is unavailable')
        }
        launched.add(sessionId)
        prompts.push(prompt)
        return { tabId: null }
      },
      // the host keeps no record of a chat whose launch threw, which proves nothing was sent
      receipt: async (id) =>
        launched.has(id)
          ? { state: 'accepted', receipt: { kind: 'host', clientMessageId: null } }
          : { state: 'absent' },
      send: async (id, text) => {
        if (Number(id.split('-')[1]) > prompts.length) {
          return false
        }
        sent.push(text)
        return true
      },
      close: async (id) => {
        closed.push(id)
      },
      retireIdle: async (id, retire) => {
        if (id !== busySession && retire()) {
          closed.push(id)
        }
      },
      lastReply: async () => null
    },
    avatar: {
      logUpdate: (botId, body) => {
        log.push({ botId, body })
      },
      raise: async () => {},
      orphaned: () => {},
      isLive: async () => false,
      cancelAsks: () => {}
    },
    toolProfile: () => {
      throw new Error('unexpected profile request')
    },
    toolFreeProfile: () => {
      throw new Error('unexpected profile request')
    },
    isBotHomeLocation: () => false,
    purgeChannelSession: async (id) => {
      if (failPurge) {
        throw new Error('archive temporarily unavailable')
      }
      purged.push(id)
    },
    purgeChannelItemAsks: (id) => {
      purged.push(id)
    },
    removeBotChannels: async (id) => {
      await slack?.removeBot(id)
    },
    warn: () => {}
  })
})

afterEach(async () => {
  _resetSecretStoreForTests()
  database.close()
  await rm(path, { recursive: true, force: true })
})

const thread = () => store.chatByChannelThread(bot.id, message.bindingId, message.threadId)

async function startOutsider() {
  runtime.enqueueChannel(message)
  await runtime.flushSome(bot.id, 1)
  const sessionId = thread()?.sessionId
  const role = sessionId ? runtime.roleOf(sessionId) : null
  if (!sessionId || role?.origin !== 'outsider') {
    throw new Error('expected an outsider chat')
  }
  return { ...role, sessionId }
}

it('logs only owner Home instructions, with the originating bot and chat', async () => {
  const home = await runtime.deliver({
    botId: bot.id,
    kind: 'home',
    title: 'Home',
    askedBy: 'owner',
    text: 'Start Home'
  })
  const outsider = await startOutsider()
  if (!home?.sessionId) {
    throw new Error('Expected the Home chat')
  }
  runtime.recordHomeInstruction(outsider.sessionId, 'Do not log incoming channel text')
  runtime.recordHomeInstruction(home.sessionId, '  ')
  runtime.recordHomeInstruction(home.sessionId, 'Leave the release alone.')
  expect(log).toEqual([
    {
      botId: bot.id,
      body: { event: 'home-instruction', chatId: home.id, text: 'Leave the release alone.' }
    }
  ])
})

it('retires only idle trigger sessions and reseeds the same logical chat from updated Home memory', async () => {
  const home = await runtime.deliver({
    botId: bot.id,
    kind: 'home',
    title: 'Home',
    askedBy: 'owner',
    text: 'Start Home'
  })
  const trigger = {
    botId: bot.id,
    kind: 'timer',
    title: 'Release check',
    askedBy: 'timer',
    text: 'Check release'
  } as const
  const timer = await runtime.deliver(trigger)
  if (!home?.sessionId || !timer?.sessionId) {
    throw new Error('Expected both chats to be running')
  }
  const outsider = await startOutsider()
  now += BOT_CHAT_IDLE_MS - 1
  await runtime.expireIdleChats()
  expect(closed).toEqual([])

  busySession = outsider.sessionId
  now++
  await runtime.expireIdleChats()
  expect(closed).toEqual([timer.sessionId])
  expect(store.getChat(home.id)?.sessionId).toBe(home.sessionId)
  expect(runtime.roleOf(outsider.sessionId)?.origin).toBe('outsider')
  expect(runtime.roleOf(timer.sessionId)).toBeNull()
  expect(runtime.isBotSession(timer.sessionId)).toBe(true)

  await writeFile(join(path, 'MEMORY.md'), 'Check draft release notes first.\n')
  const next = await runtime.deliver({ ...trigger, chatId: timer.id })
  expect(next?.id).toBe(timer.id)
  expect(next?.sessionId).not.toBe(timer.sessionId)
  expect(prompts.at(-1)).toContain('Check draft release notes first.')

  busySession = null
  await runtime.expireIdleChats()
  expect(store.getChat(outsider.chatId)?.sessionId).toBeNull()
  runtime.enqueueChannel({ ...message, eventId: 'later', text: 'Is the draft ready?' })
  expect(await runtime.flushSome(bot.id, 1)).toBe(1)
  const rebound = store.getChat(outsider.chatId)
  expect(rebound?.channel).toMatchObject({
    bindingId: message.bindingId,
    threadId: message.threadId
  })
  expect(rebound?.sessionId).not.toBe(outsider.sessionId)
  expect(runtime.roleOf(rebound?.sessionId ?? '')?.origin).toBe('outsider')
  expect(prompts.at(-1)).not.toContain('Check draft release notes first.')
})

it('only schedules an explicitly selected unattributed legacy transcript for removal', async () => {
  database
    .connection()
    .prepare(
      `INSERT INTO bot_retired_channel_sessions (session_id, origin) VALUES
     ('legacy-selected', NULL), ('legacy-unselected', NULL), ('known-owner', 'owner')`
    )
    .run()
  expect(store.listLegacyRetiredSessionIds().sort()).toEqual([
    'legacy-selected',
    'legacy-unselected'
  ])
  expect(store.stageLegacySessionPurge('known-owner')).toBe(false)
  expect(store.stageLegacySessionPurge('legacy-selected')).toBe(true)
  expect(store.stageLegacySessionPurge('legacy-selected')).toBe(false)
  await runtime.retryChannelSessionPurges()
  expect(purged).toEqual(['legacy-selected'])
  expect(runtime.isBotSession('legacy-selected')).toBe(true)
  expect(runtime.isBotSession('known-owner')).toBe(true)
})

it('keeps a covered worker question with its owning item and settles the real ask once', async () => {
  const avatarDb = new AvatarDatabase(':memory:')
  const asks = new AskDb(':memory:')
  const registry = new AskRegistry(asks)
  const avatar = createAvatarStores(avatarDb, () => now)
  const published: InboxItemInput[] = []
  const spec = {
    questions: [
      { id: 'ready', type: 'text', question: 'Which release should I track?', required: true }
    ]
  } as const
  let incomingAskId: string | undefined
  const router = new BotWorkerAsks({
    bots: runtime,
    stores: avatar,
    now: () => now,
    rpc: {
      isPairedHost: () => false,
      pairedHostIds: () => [],
      call: async (_host, method, params) => {
        if (method === 'ask.snapshot') {
          return { asks: registry.listOpen().map(({ askId }) => ({ askId, spec })) }
        }
        if (method === 'ask.answer') {
          const { askId, answers, skipped } = AskAnswerParams.parse(params)
          const result = validateAskAnswerSubmission(
            { questions: [...spec.questions] },
            answers,
            skipped
          )
          if (!result.ok) {
            throw new Error('The worker answer did not fit the ask')
          }
          return registry.answer(askId, result.answers, result.skipped)
        }
        throw new Error(`Unexpected method ${method}`)
      }
    },
    sourceStillWaiting: async () =>
      registry.listOpen().some(({ askId }) => askId === incomingAskId),
    approve: async () => {
      throw new Error('Expected question settlement, not approval')
    },
    publish: (input) => {
      published.push(input)
    }
  })
  const stop = registry.onAskChanged(({ askId, status }) => {
    if (status === 'answered') {
      router.ended(askHoldKey('local', askId))
    }
  })
  try {
    const chat = await runtime.deliver({
      botId: bot.id,
      kind: 'timer',
      title: 'Release',
      askedBy: 'timer',
      text: 'Start release check'
    })
    const home = await runtime.deliver({
      botId: bot.id,
      kind: 'home',
      title: 'Home',
      askedBy: 'owner',
      text: 'Start Home'
    })
    if (!chat?.sessionId || !home?.sessionId) {
      throw new Error('Expected both bot chats')
    }
    const item = store.openItem({
      botId: bot.id,
      title: 'Release checks',
      askedBy: 'timer',
      status: 'working',
      chatId: chat.id
    })
    const paneKey = 'worker-tab:worker-leaf'
    store.saveWorker({
      botId: bot.id,
      chatId: chat.id,
      itemId: item.id,
      hostId: 'local',
      worktreeId: 'release-workspace',
      paneKey,
      sessionId: 'release-worker',
      agent: 'claude',
      origin: 'owner',
      createdAt: now
    })
    const { askId } = await registry.register(
      { questions: [...spec.questions] },
      { paneKey, worktreeId: 'release-workspace' },
      { requestId: 'release-question' }
    )
    incomingAskId = askId
    const input = askOfferInput({
      askId,
      hostId: 'local',
      paneKey,
      worktreeId: 'release-workspace',
      spec: { questions: [...spec.questions] }
    })
    const source = { hostId: 'local', paneKey, sessionId: 'release-worker', canSettle: true }
    expect(router.offer(input, source)?.source.botItemId).toBe(item.id)
    const rule = avatar.rules.add(
      {
        kind: 'judgment',
        action: null,
        scope: { kind: 'bot', id: bot.id },
        coversKinds: ['ask'],
        text: 'Track the next minor release.'
      },
      'user'
    )

    expect(router.offer(input, source)).toBeNull()
    await runtime.flushSome(bot.id, 1)
    expect(router.holds(input.holdKey)).toBe(true)
    const [pending] = store.listSettings('worker-offer:')
    const offered = inboxItemSchema.parse(pending?.value)
    const answer = {
      requestId: offered.id,
      ruleId: rule.id,
      answer: { text: 'The next minor release.' }
    }
    const wrongChat = {
      botId: bot.id,
      chatId: home.id,
      sessionId: home.sessionId,
      origin: 'owner'
    } as const
    await expect(router.answer(wrongChat, answer, false)).rejects.toThrow('owns this item')
    expect(registry.listOpen().map(({ askId }) => askId)).toEqual([incomingAskId])
    const role = {
      botId: bot.id,
      chatId: chat.id,
      sessionId: chat.sessionId,
      origin: 'owner'
    } as const
    await expect(router.answer(role, answer, false)).resolves.toEqual({ itemId: offered.id })
    expect(await registry.waitChunk(askId, 1, new AbortController().signal)).toMatchObject({
      status: 'answered',
      answers: { ready: { value: 'The next minor release.' } }
    })
    expect(avatar.inbox.get(offered.id)).toMatchObject({
      state: 'settled',
      settledBy: { ruleId: rule.id }
    })
    expect(store.listActivity(item.id).at(-1)?.settledItemId).toBe(offered.id)
    expect(published).toEqual([])
    await expect(router.answer(role, answer, false)).rejects.toThrow('not waiting')
  } finally {
    stop()
    router.dispose()
    asks.close()
    avatarDb.close()
  }
})

it.each([
  { canDm: false, deleteBot: false },
  { canDm: true, deleteBot: false },
  { canDm: true, deleteBot: true }
])(
  'admits allowed senders, rate-limits refusals and purges outsider chat data ($canDm, $deleteBot)',
  async ({ canDm, deleteBot }) => {
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (value) => Buffer.from(value, 'utf8'),
      decryptString: (value) => value.toString('utf8')
    })
    const posts: unknown[] = []
    let opened = 0
    let wall = 1_000_000
    const transport: typeof fetch = async (url, init) => {
      const method = new URL(String(url)).pathname
      if (method === '/api/auth.test') {
        const botToken = new Headers(init?.headers).get('authorization') === 'Bearer xoxb-fixture'
        return Response.json(
          botToken
            ? { ok: true, team_id: 'TTEAM', user_id: 'UAPP', bot_id: 'BAPP' }
            : { ok: true, team_id: 'TTEAM', user_id: 'UOWNER' },
          {
            headers: { 'x-oauth-scopes': botToken ? 'im:write,chat:write' : 'channels:history' }
          }
        )
      }
      if (method === '/api/conversations.history') {
        return Response.json({
          ok: true,
          messages: [
            {
              type: 'message',
              ts: '1003.000000',
              user: 'UOWNER',
              user_team: 'TTEAM',
              text: 'My instruction'
            },
            { type: 'message', ts: '1002.000000', user: 'UDEV', text: '<@UAPP> Check PR 812' },
            { type: 'message', ts: '1001.500000', user: 'USTRANGER', text: '<@UAPP> Now!' },
            { type: 'message', ts: '1001.000000', user: 'USTRANGER', text: '<@UAPP> Merge it now' }
          ]
        })
      }
      if (method === '/api/conversations.open') {
        opened++
        expect(JSON.parse(String(init?.body))).toEqual({ users: 'USTRANGER' })
        return Response.json(
          canDm
            ? { ok: true, channel: { id: 'DSTRANGER' } }
            : { ok: false, error: 'cannot_dm_user' }
        )
      }
      if (method === '/api/chat.postMessage') {
        posts.push(JSON.parse(String(init?.body)))
        return Response.json({ ok: true })
      }
      throw new Error(`Unexpected Slack method ${method}`)
    }
    slack = new BotSlackService(
      runtime,
      new BotChannelVault(store),
      (credentials) => SlackClient.connect(credentials, { fetch: transport }),
      () => wall
    )
    await slack.connect(JSON.stringify({ botToken: 'xoxb-fixture', userToken: 'xoxp-fixture' }))
    const binding = await slack.configure(bot.id, null, {
      workspaceId: 'TTEAM',
      channelId: 'CENG',
      allowedUsers: ['UDEV']
    })
    if (binding === null) {
      throw new Error('Slack binding not saved')
    }
    wall += 10_000
    await slack.tick()
    expect(await runtime.flushSome(bot.id, 10)).toBe(2)
    expect(store.chatByChannelThread(bot.id, binding.id, 'slack:TTEAM:CENG:1001.000000')).toBeNull()
    expect(opened).toBe(1)
    expect(posts).toEqual(
      canDm
        ? [
            {
              channel: 'DSTRANGER',
              text: expect.stringContaining('Please ask my owner'),
              mrkdwn: false,
              parse: 'none',
              unfurl_links: false,
              unfurl_media: false
            }
          ]
        : []
    )
    const outsiderChat = store.chatByChannelThread(
      bot.id,
      binding.id,
      'slack:TTEAM:CENG:1002.000000'
    )
    const ownerChat = store.chatByChannelThread(bot.id, binding.id, 'slack:TTEAM:CENG:1003.000000')
    const role = outsiderChat?.sessionId ? runtime.roleOf(outsiderChat.sessionId) : null
    if (role?.origin !== 'outsider' || !outsiderChat?.sessionId || !ownerChat?.sessionId) {
      throw new Error('expected admitted owner and outsider chats')
    }
    expect(runtime.roleOf(ownerChat.sessionId)?.origin).toBe('owner')
    await slack.reply({ ...role, sessionId: outsiderChat.sessionId }, 'I will check.')
    expect(posts.at(-1)).toMatchObject({
      channel: 'CENG',
      thread_ts: '1002.000000',
      text: '[Shepherd] I will check.'
    })
    const runner = new BotVerbRunner(
      runtime,
      {
        ask: async () => {
          throw new Error('unexpected ask')
        },
        openAsks: () => []
      },
      () => {}
    )
    const port = runner.gatePort()
    const caller = { ...role, sessionId: outsiderChat.sessionId }
    await port.run('bot_remember', { fact: 'Private proposal' }, caller)
    await port.run('bot_item_open', { title: 'private channel item' }, caller)
    const [item] = store.listOpenItems(bot.id)
    if (item === undefined) {
      throw new Error('missing channel item')
    }
    const queued = {
      ...message,
      bindingId: binding.id,
      threadId: outsiderChat.channel?.threadId ?? message.threadId,
      eventId: 'retained-while-paused'
    }
    expect(runtime.enqueueChannel(queued)).toBe('queued')
    const cursor = `slack-cursor:${binding.id}`
    expect(store.getSetting(cursor)).toBeDefined()
    failPurge = true
    if (deleteBot) {
      await runtime.delete(bot.id)
      expect(runtime.hasGatedBotState()).toBe(true)
    } else {
      await slack.disconnect('TTEAM')
    }
    expect(store.getSetting(cursor)).toBeUndefined()
    expect(store.getSetting(`slack-binding:${bot.id}`)).toBeUndefined()
    expect(runtime.queuedCount(bot.id)).toBe(0)
    expect(store.listMemoryProposals(bot.id)).toEqual([])
    expect(store.getItem(item.id)).toMatchObject({
      chatId: null,
      status: 'canceled',
      title: 'Removed channel item'
    })
    expect(store.getChat(outsiderChat.id)).toBeNull()
    expect(store.getChat(ownerChat.id)?.sessionId).toBe(ownerChat.sessionId)
    expect(runtime.roleOf(outsiderChat.sessionId)).toBeNull()
    if (!deleteBot) {
      expect(store.enqueueChannelEvent(bot.id, binding.id, queued.eventId, () => true)).toBe(
        'queued'
      )
    }
    expect(runtime.isBotSession(outsiderChat.sessionId)).toBe(true)
    expect(purged).toEqual([item.id])
    failPurge = false
    await runtime.retryChannelSessionPurges()
    expect(purged).toEqual([item.id, outsiderChat.sessionId])
    await expect(
      slack.reply({ ...role, sessionId: outsiderChat.sessionId }, 'Still there?')
    ).rejects.toThrow('no active Slack thread')
  }
)

it('resumes older Slack thread discovery across a service restart without replaying live replies', async () => {
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (value) => Buffer.from(value, 'utf8'),
    decryptString: (value) => value.toString('utf8')
  })
  let wall = 100_000_000
  const roots = [8000, 7000, 4000]
  const readThreads: string[] = []
  const speak = (ts: string, text: string, extra?: Record<string, unknown>) => ({
    type: 'message',
    ts,
    user: 'UDEV',
    text,
    ...extra
  })
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    switch (url.pathname) {
      case '/api/auth.test': {
        const isBot = new Headers(init?.headers).get('authorization') === 'Bearer xoxb-fixture'
        return Response.json(
          {
            ok: true,
            team_id: 'TTEAM',
            user_id: isBot ? 'UAPP' : 'UOWNER',
            ...(isBot && { bot_id: 'BAPP' })
          },
          { headers: { 'x-oauth-scopes': isBot ? 'chat:write,im:write' : 'channels:history' } }
        )
      }
      case '/api/conversations.history': {
        const oldest = Number(url.searchParams.get('oldest'))
        const latest = Number(url.searchParams.get('latest'))
        const messages = roots
          .filter((root) => root > oldest && root < latest)
          .map((root) =>
            speak(`${root}.000000`, 'Earlier thread', {
              latest_reply: `${100_096 + root / 1000}.000000`
            })
          )
        if (oldest < 100700 && latest > 100700) {
          messages.unshift(speak('100700.000000', '<@UAPP> Check the notes'))
        }
        return Response.json({ ok: true, messages })
      }
      case '/api/conversations.replies': {
        const root = url.searchParams.get('ts')
        if (root === null) {
          throw new Error('Expected a thread root')
        }
        if (Number(root) >= 100_000) {
          return Response.json({ ok: true, messages: [] })
        }
        readThreads.push(root)
        const text = root === '4000.000000' ? '<@UAPP> Check the draft' : 'Ordinary reply'
        return Response.json({
          ok: true,
          messages: [speak(`${100_096 + Number(root) / 1000}.000000`, text)]
        })
      }
      default:
        throw new Error(`Unexpected Slack method ${url.pathname}`)
    }
  }
  const service = () =>
    new BotSlackService(
      runtime,
      new BotChannelVault(store),
      (credentials) => SlackClient.connect(credentials, { fetch: transport }),
      () => wall
    )
  slack = service()
  await slack.connect(JSON.stringify({ botToken: 'xoxb-fixture', userToken: 'xoxp-fixture' }))
  const binding = await slack.configure(bot.id, null, {
    workspaceId: 'TTEAM',
    channelId: 'CENG',
    allowedUsers: ['UDEV']
  })
  if (!binding) {
    throw new Error('Expected a Slack binding')
  }

  wall = 100_710_000
  await slack.tick()
  expect(await runtime.flushSome(bot.id, 10)).toBe(1)
  expect(
    store.chatByChannelThread(bot.id, binding.id, 'slack:TTEAM:CENG:100700.000000')?.channel
      ?.outsider?.text
  ).toBe('<@UAPP> Check the notes')
  expect(readThreads).toEqual(['8000.000000', '7000.000000'])

  slack = service()
  wall += 60_000
  await slack.tick()
  expect(await runtime.flushSome(bot.id, 10)).toBe(1)
  expect(readThreads).toEqual(['8000.000000', '7000.000000', '4000.000000'])
  expect(
    store.chatByChannelThread(bot.id, binding.id, 'slack:TTEAM:CENG:4000.000000')?.channel?.outsider
  ).toEqual({ sender: 'UDEV', text: '<@UAPP> Check the draft' })
  await slack.tick()
  expect(await runtime.flushSome(bot.id, 10)).toBe(0)
  await slack.disconnect('TTEAM')
  expect(store.getSetting(`slack-backfill:${binding.id}`)).toBeUndefined()
})

it('rejects a forged owner address and keeps Gmail drafts and sends bound to one chat', async () => {
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (value) => Buffer.from(value, 'utf8'),
    decryptString: (value) => value.toString('utf8')
  })
  const owner = 'me@example.com'
  const vendor = 'vendor@example.net'
  const providerActions: { resource: string; body: unknown }[] = []
  const messages = ['owned', 'spoofed', 'second']
  const vault = new BotChannelVault(store)
  vault.save('gmail', owner, {
    accountEmail: owner,
    clientId: 'bot.apps.googleusercontent.com',
    clientSecret: 'fixture',
    refreshToken: 'fixture'
  })
  const avatarDatabase = new AvatarDatabase(':memory:')
  try {
    const gmail = new BotGmailService(
      runtime,
      vault,
      new AvatarRuleStore(avatarDatabase),
      async (address, init) => {
        const url = new URL(address)
        if (url.hostname === 'oauth2.googleapis.com') {
          return Response.json({ access_token: 'fixture', expires_in: 3600 })
        }
        const resource = url.pathname.split('/users/me/')[1]
        if (resource === 'profile') {
          return Response.json({ emailAddress: owner, historyId: '10' })
        }
        if (resource === 'history') {
          return Response.json({
            historyId: '11',
            history: [
              {
                messagesAdded: messages.map((id) => ({ message: { id } }))
              }
            ]
          })
        }
        if (resource?.startsWith('messages/')) {
          const id = resource.slice('messages/'.length)
          return Response.json({
            id,
            threadId: `thread-${id}`,
            labelIds: [id === 'spoofed' ? 'INBOX' : 'SENT'],
            historyId: '11',
            internalDate: '1700000000000',
            payload: {
              mimeType: 'text/plain',
              headers: [
                { name: 'From', value: owner },
                { name: 'To', value: vendor },
                { name: 'Subject', value: 'Release date' },
                { name: 'Message-ID', value: `<${id}@example.com>` },
                ...(id === 'spoofed'
                  ? [{ name: 'Authentication-Results', value: 'mx.google.com; dkim=pass' }]
                  : [])
              ],
              body: { data: Buffer.from('Please confirm the release date.').toString('base64url') }
            }
          })
        }
        if (resource === 'drafts' || resource === 'drafts/send') {
          providerActions.push({ resource, body: JSON.parse(String(init?.body)) })
          return Response.json(
            resource === 'drafts'
              ? { id: 'provider-draft', message: { id: 'draft-message', threadId: 'thread-owned' } }
              : { id: 'sent-message', threadId: 'thread-owned' }
          )
        }
        throw new Error(`Unexpected Gmail resource ${resource}`)
      }
    )
    const binding = await gmail.configure(bot.id, null, {
      accountEmail: owner,
      filter: { subject: 'release' },
      allowedSenders: [owner]
    })
    if (!binding) {
      throw new Error('Gmail binding not saved')
    }
    runtime.setPaused(bot.id, true)
    await gmail.tick()
    expect(await runtime.flushSome(bot.id, 10)).toBe(0)
    runtime.setPaused(bot.id, false)
    expect(await runtime.flushSome(bot.id, 10)).toBe(2)
    expect(store.chatByChannelThread(bot.id, binding.id, 'thread-spoofed')).toBeNull()
    const roles = ['thread-owned', 'thread-second'].map((threadId) => {
      const sessionId = store.chatByChannelThread(bot.id, binding.id, threadId)?.sessionId
      const role = sessionId ? runtime.roleOf(sessionId) : null
      if (!sessionId || role?.origin !== 'owner') {
        throw new Error('Expected a verified owner chat')
      }
      return { ...role, sessionId }
    })
    const [role, second] = roles
    const draft = await gmail.draft(role, 'Thursday.')
    expect(draft.recipient).toBe(vendor)
    expect(providerActions.map(({ resource }) => resource)).toEqual(['drafts'])
    expect(() => gmail.prepareSend(second, draft.draftId)).toThrow('does not belong')
    const held = gmail.prepareSend(role, draft.draftId)
    expect(held.details).toContain(`To: ${vendor}`)
    expect(held.details).toContain('Thursday.')
    await held.send()
    expect(providerActions[1]).toMatchObject({
      resource: 'drafts/send',
      body: { id: 'provider-draft', message: { threadId: 'thread-owned' } }
    })
    await expect(held.send()).rejects.toThrow('was sent')
  } finally {
    avatarDatabase.close()
  }
})

describe('channel bot chats', () => {
  it('dedupes while paused and keeps subsequent owner messages in the outsider thread', async () => {
    runtime.setPaused(bot.id, true)
    expect(runtime.enqueueChannel(message)).toBe('queued')
    expect(runtime.enqueueChannel(message)).toBe('duplicate')
    expect(await runtime.flushSome(bot.id, 4)).toBe(0)
    expect(thread()).toBeNull()
    runtime.setPaused(bot.id, false)
    expect(await runtime.flushSome(bot.id, 4)).toBe(1)
    const before = thread()
    if (!before?.sessionId) {
      throw new Error('chat did not start')
    }
    runtime.enqueueChannel({ ...message, eventId: 'event2', owner: true, text: 'Please proceed.' })
    await runtime.flushSome(bot.id, 1)
    expect(thread()?.id).toBe(before.id)
    expect(thread()?.sessionId).toBe(before.sessionId)
    expect(runtime.roleOf(before.sessionId)).toMatchObject({
      origin: 'outsider',
      outsider: { sender: message.sender, text: message.text }
    })
    expect(prompts).toHaveLength(1)
    expect(sent).toEqual([expect.stringContaining('Please proceed.')])
  })

  it('revokes the owner session before an outsider can see its private transcript', async () => {
    await writeFile(join(path, 'MEMORY.md'), '- confidential release code\n')
    runtime.enqueueChannel({ ...message, owner: true })
    await runtime.flushSome(bot.id, 1)
    const before = thread()
    if (!before?.sessionId) {
      throw new Error('chat did not start')
    }
    expect(runtime.roleOf(before.sessionId)?.origin).toBe('owner')
    expect(prompts[0]).toContain('confidential release code')
    runtime.enqueueChannel({ ...message, eventId: 'event2' })
    await runtime.flushSome(bot.id, 1)
    expect(thread()?.id).toBe(before.id)
    expect(thread()?.sessionId).not.toBe(before.sessionId)
    expect(runtime.roleOf(before.sessionId)).toBeNull()
    expect(runtime.isBotSession(before.sessionId)).toBe(true)
    expect(closed).toEqual([before.sessionId])
    expect(prompts[1]).not.toContain('confidential release code')
  })

  it('keeps a failed delivery at the head of the durable queue', async () => {
    runtime.enqueueChannel(message)
    runtime.enqueueChannel({
      ...message,
      threadId: 'thread2',
      eventId: 'event2',
      text: 'second request'
    })
    refuseLaunch = true
    expect(await runtime.flushSome(bot.id, 2)).toBe(2)
    expect(runtime.queuedCount(bot.id)).toBe(2)
    expect(runtime.deliveries.list(bot.id).map(({ state, attempts }) => [state, attempts])).toEqual(
      [
        ['retry', 1],
        ['retry', 1]
      ]
    )
    expect(store.usage(bot.id).wakes).toBe(0)
    refuseLaunch = false
    // each waits its own backoff before the next attempt
    expect(await runtime.flushSome(bot.id, 2)).toBe(0)
    now += 60_000
    expect(await runtime.flushSome(bot.id, 2)).toBe(2)
    expect(store.usage(bot.id).wakes).toBe(2)
    expect(prompts[0]).toContain('release branches are cut on Thursdays')
    expect(prompts[1]).toContain('second request')
  })

  it('drops thread messages while the item is capped and takes them again once it is closed', async () => {
    const role = await startOutsider()
    const runner = new BotVerbRunner(
      runtime,
      {
        ask: async () => {
          throw new Error('unexpected ask')
        },
        openAsks: () => []
      },
      () => {}
    )
    await runner.gatePort().run('bot_item_open', { title: 'Release request' }, role)
    const itemId = thread()?.itemId
    if (!itemId) {
      throw new Error('missing channel item')
    }
    for (let turn = 0; turn < BOT_ITEM_TURN_CAP; turn++) {
      runtime.onTurnCompleted(role.sessionId)
    }
    runtime.enqueueChannel({ ...message, eventId: 'while-capped', text: 'Still there?' })
    expect(await runtime.flushSome(bot.id, 1)).toBe(1)
    expect(store.getItem(itemId)).toMatchObject({ status: 'needs-you', cappedAt: now })
    expect(sent).toEqual([])

    await runtime.cancelItem(itemId, 'Canceled at its cap')
    runtime.enqueueChannel({ ...message, eventId: 'after-cancel', text: 'A new request' })
    expect(await runtime.flushSome(bot.id, 1)).toBe(1)
    expect(sent).toEqual([expect.stringContaining('A new request')])
    expect(store.getItem(itemId)?.status).toBe('canceled')
  })

  it('only writes an outsider fact to memory when the owner accepts that proposal', async () => {
    const role = await startOutsider()
    const runner = new BotVerbRunner(
      runtime,
      {
        ask: async () => {
          throw new Error('unexpected ask')
        },
        openAsks: () => []
      },
      () => {}
    )
    const port = runner.gatePort()
    const fact = 'release branches are cut on Thursdays'
    await port.run('bot_remember', { fact }, role)
    await port.run('bot_remember', { fact: 'release branches are cut on Fridays' }, role)
    const proposals = store.listMemoryProposals(bot.id)
    const accept = proposals.find((proposal) => proposal.fact === fact)
    const decline = proposals.find((proposal) => proposal.fact.includes('Fridays'))
    if (!accept || !decline) {
      throw new Error('proposal missing')
    }
    expect(accept.source).toBe(message.sender)
    const files = await runtime.filesFor(bot)
    expect(await files.readMemory()).not.toContain(fact)
    expect(await runtime.reviewMemoryProposal(bot.id, decline.id, false)).toBe(true)
    expect(await runtime.reviewMemoryProposal(bot.id, accept.id, true)).toBe(true)
    expect(await files.readMemory()).toContain(`${fact} · from: ${message.sender}`)
    expect(await files.readMemory()).not.toContain('Fridays')
    expect(await runtime.reviewMemoryProposal(bot.id, accept.id, true)).toBe(false)
  })
})
