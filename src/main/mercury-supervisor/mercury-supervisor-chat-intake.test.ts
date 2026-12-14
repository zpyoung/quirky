import { afterEach, describe, expect, it } from 'vitest'
import type { BotTrigger } from '../bots/bot-trigger-queue'
import {
  bindMercuryBotIntake,
  routeMercuryChatMessage,
  type MercuryBotIntake
} from './mercury-supervisor-chat-intake'

type Chat = NonNullable<ReturnType<MercuryBotIntake['chatBySession']>>
const bot = { id: 'bot-1', name: 'Scout', deletedAt: null }
const chat = (patch: Partial<Chat> = {}): Chat => ({
  id: 'chat-1',
  botId: 'bot-1',
  kind: 'home',
  ...patch
})

function intake(options: { chats?: Map<string, Chat>; admits?: boolean; engine?: string } = {}) {
  const delivered: { occurrenceKey: string; trigger: BotTrigger }[] = []
  const chats = options.chats ?? new Map([['sess-m', chat()]])
  const port: MercuryBotIntake = {
    chatBySession: (sessionId) => chats.get(sessionId) ?? null,
    getBot: (botId) => (botId === bot.id ? bot : null),
    engine: () => (options.engine === 'claude' ? 'claude' : 'mercury'),
    admits: () =>
      options.admits === false ? { ok: false, reason: 'unattended-unmetered' } : { ok: true },
    deliver: async (occurrence) => {
      delivered.push(occurrence)
      return chats.get('sess-m') ?? null
    }
  }
  bindMercuryBotIntake(port)
  return { delivered, chats }
}

const send = (sessionId = 'sess-m', operationId = 'op-1') =>
  routeMercuryChatMessage({ sessionId, onMercury: true, text: 'Check the build', operationId })

afterEach(() => bindMercuryBotIntake(null))

describe('routeMercuryChatMessage', () => {
  it("hands a message for a bot's Mercury chat to that bot's durable intake, once per operation", async () => {
    const { delivered } = intake()
    expect(await send()).toEqual({ kind: 'delivered', chatId: 'chat-1' })
    await send()
    // the bot, chat and who pays come from the chat record, never from the sender
    expect(delivered.map((entry) => entry.occurrenceKey)).toEqual([
      'avatar-chat:op-1',
      'avatar-chat:op-1'
    ])
    expect(delivered[0]?.trigger).toMatchObject({
      botId: 'bot-1',
      kind: 'avatar',
      askedBy: 'avatar',
      chatId: 'chat-1'
    })
  })

  it('leaves chats on other engines to the direct send', async () => {
    const { delivered } = intake()
    expect(
      await routeMercuryChatMessage({
        sessionId: 'sess-c',
        onMercury: false,
        text: 'hi',
        operationId: 'op-2'
      })
    ).toEqual({ kind: 'not-mercury' })
    expect(delivered).toEqual([])
  })

  it('refuses a session a reset retired, and one no bot owns', async () => {
    const { delivered, chats } = intake()
    // a reset retires the session: the chat record stays, but no longer answers for it
    chats.delete('sess-m')
    expect((await send('sess-m')).kind).toBe('refused')
    expect((await send('avatar-session')).kind).toBe('refused')
    expect(delivered).toEqual([])
  })

  it('refuses review and channel chats, a bot back on Claude, and an unmetered profile', async () => {
    const review = intake({ chats: new Map([['sess-m', chat({ kind: 'review' })]]) })
    expect((await send()).kind).toBe('refused')
    const thread = { kind: 'slack' as const, bindingId: 'b1', threadId: 't1', outsider: null }
    const channel = intake({ chats: new Map([['sess-m', chat({ channel: thread })]]) })
    expect((await send()).kind).toBe('refused')
    const switched = intake({ engine: 'claude' })
    expect((await send()).kind).toBe('refused')
    const unmetered = intake({ admits: false })
    expect(await send()).toEqual({
      kind: 'refused',
      reason: "Scout can't take Mercury work now (unattended-unmetered)."
    })
    expect([review, channel, switched, unmetered].flatMap(({ delivered }) => delivered)).toEqual([])
  })

  it('refuses when no Bots runtime is bound on this host', async () => {
    bindMercuryBotIntake(null)
    expect((await send()).kind).toBe('refused')
  })
})
