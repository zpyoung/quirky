import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { BotDefinition } from '../../../shared/bots/bot-types'
import { _resetSecretStoreForTests, setSecretStore } from '../../../shared/secret-store'
import { AvatarDatabase } from '../../avatar/avatar-database'
import { AvatarRuleStore } from '../../avatar/avatar-rule-store'
import { BotChannelVault } from '../bot-channel-vault'
import { BotDatabase } from '../bot-database'
import { BotRuntime } from '../bot-runtime'
import { BotStore } from '../bot-store'
import type { GmailFetch } from './gmail-api'
import { BotGmailService } from './gmail-service'

const owner = 'owner@example.com'
const recipient = 'recipient@example.net'
const revokeUrl = 'https://oauth2.googleapis.com/revoke'
const credentials = {
  accountEmail: owner,
  clientId: 'bot.apps.googleusercontent.com',
  clientSecret: 'fixture-secret',
  refreshToken: 'fixture-refresh'
}
const bindingInput = { accountEmail: owner, filter: { subject: 'release' }, allowedSenders: [] }
const bot: BotDefinition = {
  id: 'bot-one',
  name: 'Release bot',
  instructions: '',
  channels: ['home'],
  schedule: null,
  template: null,
  model: null,
  paused: true,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null
}
const other = { ...bot, id: 'bot-two', name: 'Other bot' }

let bots: BotDatabase
let avatar: AvatarDatabase
let store: BotStore
let runtime: BotRuntime
let vault: BotChannelVault

beforeEach(() => {
  bots = new BotDatabase(':memory:')
  avatar = new AvatarDatabase(':memory:')
  store = new BotStore(bots)
  store.saveBot(bot)
  runtime = new BotRuntime({
    store,
    launcher: {
      ensureHome: async () => {
        throw new Error('A paused bot should not open a workspace')
      },
      mintSessionId: () => randomUUID(),
      launch: async () => {
        throw new Error('A paused bot should not start a session')
      },
      send: async () => false,
      close: async () => {},
      retireIdle: async () => {},
      lastReply: async () => null
    },
    avatar: {
      logUpdate: () => {},
      raise: async () => {},
      orphaned: () => {},
      isLive: async () => false,
      cancelAsks: () => {}
    },
    toolProfile: () => {
      throw new Error('Unexpected profile request')
    },
    toolFreeProfile: () => {
      throw new Error('Unexpected profile request')
    },
    isBotHomeLocation: () => false
  })
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (value) => Buffer.from(value, 'utf8'),
    decryptString: (value) => value.toString('utf8')
  })
  vault = new BotChannelVault(store)
  vault.save('gmail', owner, credentials)
})

/** The triggers waiting for the bot, oldest first. */
function waiting() {
  return runtime.deliveries
    .list(bot.id, ['ready', 'retry'])
    .toReversed()
    .flatMap(({ trigger }) => (trigger === null ? [] : [trigger]))
}

afterEach(() => {
  _resetSecretStoreForTests()
  avatar.close()
  bots.close()
})

function service(fetch?: GmailFetch): BotGmailService {
  return new BotGmailService(runtime, vault, new AvatarRuleStore(avatar), fetch)
}

function provider(messages: Readonly<Record<string, string>>): GmailFetch {
  return async (address) => {
    if (address === 'https://oauth2.googleapis.com/token') {
      return Response.json({ access_token: 'fixture-access', expires_in: 3600 })
    }
    const { pathname } = new URL(address)
    if (pathname === '/gmail/v1/users/me/profile') {
      return Response.json({ emailAddress: owner, historyId: '10' })
    }
    if (pathname === '/gmail/v1/users/me/history') {
      return Response.json({
        historyId: '11',
        history: [{ messagesAdded: Object.keys(messages).map((id) => ({ message: { id } })) }]
      })
    }
    const id = pathname.slice('/gmail/v1/users/me/messages/'.length)
    if (pathname.startsWith('/gmail/v1/users/me/messages/') && Object.hasOwn(messages, id)) {
      return Response.json({
        id,
        threadId: `thread-${id}`,
        historyId: '11',
        internalDate: '1700000000000',
        labelIds: ['SENT'],
        payload: {
          mimeType: 'text/plain',
          headers: [
            { name: 'From', value: owner },
            { name: 'To', value: recipient },
            { name: 'Subject', value: 'release' }
          ],
          body: { data: Buffer.from(messages[id], 'utf8').toString('base64url') }
        }
      })
    }
    throw new Error(`Unexpected Gmail resource: ${pathname}`)
  }
}

function savedBinding(botId: string, accountEmail = owner): string {
  const id = randomUUID()
  store.setSetting(`gmail-binding:${botId}`, { ...bindingInput, accountEmail, id })
  return id
}

function savedThread(botId: string, bindingId: string, threadId: string, accountEmail = owner) {
  const keys = [
    `gmail-cursor:${bindingId}`,
    `gmail-route:${accountEmail}:${threadId}`,
    `gmail-draft:${threadId}`
  ]
  const values = [
    { accountEmail, historyId: '10', checkedAt: 0 },
    { botId, bindingId, replyTo: { messageId: 'message', recipient } },
    {
      botId,
      bindingId,
      draftId: 'provider-draft',
      chatId: 'chat',
      sessionId: 'session',
      reply: {
        accountEmail,
        threadId,
        recipient,
        subject: 'Release',
        text: 'Draft kept in Gmail.',
        inReplyTo: '<release@example.com>',
        digest: 'fixture-digest'
      }
    }
  ]
  keys.forEach((key, index) => store.setSetting(key, values[index]))
  return { keys, values }
}

it('enqueues a UTF-8 prefix of an oversized body without splitting a character', async () => {
  const ascii = 'a'.repeat(32 * 1024 - 5)
  const expected = `${ascii}🧪`
  const gmail = service(provider({ large: `${expected}étail`, small: 'réponse' }))
  const binding = await gmail.configure(bot.id, null, bindingInput)
  if (binding === null) {
    throw new Error('Gmail binding was not saved')
  }
  await gmail.tick()
  const bodies = waiting().map(({ text }) => text.slice(text.indexOf('\n') + 1))
  expect(bodies).toEqual([expected, 'réponse'])

  await gmail.configure(bot.id, binding.id, null)
  expect(waiting()).toEqual([])
  expect(store.listSettings('gmail-')).toEqual([])
  expect(gmail.settings(bot.id).accountEmail).toBe(owner)
})

it('purges only the deleted bot while shared, then revokes the last binding', async () => {
  store.saveBot(other)
  const binding = savedBinding(bot.id)
  const otherBinding = savedBinding(other.id)
  const removed = savedThread(bot.id, binding, 'current')
  const stale = savedThread(bot.id, randomUUID(), 'previous')
  const retained = savedThread(other.id, otherBinding, 'other')
  const orphanCursor = `gmail-cursor:${randomUUID()}`
  store.setSetting(orphanCursor, {
    accountEmail: owner,
    botId: bot.id,
    historyId: '10',
    checkedAt: 0
  })
  const queuedBinding = randomUUID()
  const queuedCursor = `gmail-cursor:${queuedBinding}`
  store.setSetting(queuedCursor, { accountEmail: owner, historyId: '10', checkedAt: 0 })
  runtime.deliveries.intake({
    botId: bot.id,
    occurrenceKey: 'deferred:earlier-binding',
    source: 'deferred',
    trigger: {
      botId: bot.id,
      kind: 'gmail',
      title: 'release',
      askedBy: 'owner',
      text: 'An earlier binding queued this message.',
      channel: { kind: 'gmail', bindingId: queuedBinding, threadId: 'paused', outsider: null }
    }
  })
  const requests: { address: string; init?: RequestInit }[] = []
  const gmail = service(async (address, init) => {
    requests.push({ address, ...(init === undefined ? {} : { init }) })
    return new Response(null, { status: address === revokeUrl ? 200 : 404 })
  })

  await gmail.removeBot(bot.id)
  expect(requests).toEqual([])
  expect(gmail.settings(bot.id).binding).toBeNull()
  expect(gmail.settings(other.id).binding?.id).toBe(otherBinding)
  expect(gmail.settings(other.id).accountEmail).toBe(owner)
  for (const key of [...removed.keys, ...stale.keys, orphanCursor, queuedCursor]) {
    expect(store.getSetting(key)).toBeUndefined()
  }
  expect(retained.keys.map((key) => store.getSetting(key))).toEqual(retained.values)

  await gmail.removeBot(other.id)
  expect(requests.map(({ address }) => address)).toEqual([revokeUrl])
  expect(requests[0].init?.method).toBe('POST')
  expect(String(requests[0].init?.body)).toBe(`token=${credentials.refreshToken}`)
  expect(store.listSettings('gmail-')).toEqual([])
  expect(vault.read('gmail', owner)).toBeNull()
})

it.each([
  ['disconnect', (gmail: BotGmailService) => gmail.disconnect(owner)],
  ['last bot deletion', (gmail: BotGmailService) => gmail.removeBot(bot.id)]
] as const)('retains protected retry state when %s fails', async (_operation, remove) => {
  const binding = savedBinding(bot.id)
  const current = savedThread(bot.id, binding, 'current')
  const stale = savedThread(bot.id, randomUUID(), 'stale')
  const accountOnlyCursor = `gmail-cursor:${randomUUID()}`
  store.setSetting(accountOnlyCursor, { accountEmail: owner, historyId: '9', checkedAt: 0 })
  const unrelated = savedThread(other.id, randomUUID(), 'different-account', recipient)
  let attempts = 0
  const fetch: GmailFetch = async (address) => {
    if (address !== revokeUrl) {
      throw new Error('Unexpected Gmail API request')
    }
    attempts++
    return Response.json(
      {
        error: attempts === 1 ? 'temporarily_unavailable' : 'invalid_token',
        error_description: credentials.refreshToken
      },
      { status: attempts === 1 ? 503 : 400 }
    )
  }
  const gmail = service(fetch)

  const failure = await remove(gmail).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(Error)
  expect(String(failure)).toContain('HTTP 503')
  expect(String(failure)).not.toContain(credentials.refreshToken)
  expect(vault.read('gmail', owner)).toEqual(credentials)
  expect(gmail.settings(bot.id).binding?.id).toBe(binding)
  expect(current.keys.map((key) => store.getSetting(key))).toEqual(current.values)

  const restarted = service(fetch)
  await remove(restarted)
  expect(restarted.settings(bot.id)).toMatchObject({ accountEmail: null, binding: null })
  for (const key of [...current.keys, ...stale.keys, accountOnlyCursor]) {
    expect(store.getSetting(key)).toBeUndefined()
  }
  expect(unrelated.keys.map((key) => store.getSetting(key))).toEqual(unrelated.values)
  expect(vault.read('gmail', owner)).toBeNull()
})

it('does not restore the cursor when an aborted history request resolves after disconnect', async () => {
  const started = Promise.withResolvers<AbortSignal | null | undefined>()
  const history = Promise.withResolvers<Response>()
  const fetch = provider({})
  const gmail = service(async (address, init) => {
    if (address === revokeUrl) {
      return new Response(null, { status: 200 })
    }
    if (new URL(address).pathname === '/gmail/v1/users/me/history') {
      started.resolve(init?.signal)
      return history.promise
    }
    return fetch(address, init)
  })
  await gmail.configure(bot.id, null, bindingInput)
  const polling = gmail.tick()
  const signal = await started.promise
  await gmail.disconnect(owner)
  expect(signal?.aborted).toBe(true)
  history.resolve(Response.json({ historyId: '11' }))
  await polling
  expect(store.listSettings('gmail-')).toEqual([])
})
