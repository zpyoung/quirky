import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BotDefinition } from '../../shared/bots/bot-types'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import { mercuryBotRead, mercuryBotRevision, mercuryBotUpdate } from './mercury-bot-resource'
import { MercuryMcpBridge, type MercuryLiveSession } from './mercury-mcp-bridge'
import { MercuryProposalService } from './mercury-proposal-service'
import { MercuryProposalStore } from './mercury-proposal-store'
import { mercuryToolCatalog, type MercuryBridgeTool } from './mercury-tool-catalog'
import type { MercuryToolRole } from './mercury-tool-contract'
import { MercuryToolTurns } from './mercury-tool-turns'

const AVATAR_SLOT: MercuryProfileSlot = { quirkyProfileId: 'qp', role: 'avatar' }
const BOT_SLOT: MercuryProfileSlot = { quirkyProfileId: 'qp', role: 'bot', botId: 'b1' }
const KEYS = new Map([
  ['qp/avatar', 'avatar-profile'],
  ['qp/bot/b1', 'bot-profile']
])

function slotKey(slot: MercuryProfileSlot): string {
  return KEYS.get(slot.role === 'bot' ? `qp/bot/${slot.botId}` : 'qp/avatar') ?? ''
}

const BOT: BotDefinition = {
  id: 'b1',
  name: 'Scout',
  instructions: 'Watch.',
  channels: ['home'],
  schedule: null,
  template: null,
  model: null,
  paused: false,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null
}

type Client = {
  url: string
  token: string
  session: string | null
  post(body: unknown, headers?: Record<string, string>): Promise<Response>
  rpc(method: string, params?: unknown): Promise<unknown>
  call(name: string, args: unknown): Promise<unknown>
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
}

/** The JSON a tool call's single text block carries. */
function toolOutput(reply: unknown): unknown {
  const content = field(field(reply, 'result'), 'content')
  const text = field(Array.isArray(content) ? content[0] : undefined, 'text')
  return typeof text === 'string' ? JSON.parse(text) : null
}

function toolNames(reply: unknown): string[] {
  const tools = field(field(reply, 'result'), 'tools')
  return Array.isArray(tools) ? tools.map((tool) => String(field(tool, 'name'))) : []
}

function refused(code: string): unknown {
  return { ok: false, error: { code } }
}

function client(endpoint: { url: string; token: string }): Client {
  let id = 0
  const self: Client = {
    ...endpoint,
    session: null,
    post: (body, headers = {}) =>
      fetch(self.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${self.token}`,
          ...(self.session === null ? {} : { 'mcp-session-id': self.session }),
          ...headers
        },
        body: typeof body === 'string' ? body : JSON.stringify(body)
      }),
    rpc: async (method, params = {}) => {
      const response = await self.post({ jsonrpc: '2.0', id: (id += 1), method, params })
      if (method === 'initialize') {
        self.session = response.headers.get('mcp-session-id')
      }
      return response.json()
    },
    call: async (name, args) => toolOutput(await self.rpc('tools/call', { name, arguments: args }))
  }
  return self
}

describe('MercuryMcpBridge', () => {
  let dir = ''
  let bridge: MercuryMcpBridge
  let turns: MercuryToolTurns
  let live: Map<string, MercuryLiveSession>
  let store: MercuryProposalStore
  let catalogs: Map<MercuryToolRole, MercuryBridgeTool[]>
  let busy: string[]

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mercury-bridge-'))
    const bots = new Map([['b1', BOT]])
    const port = {
      get: (botId: string) => bots.get(botId) ?? null,
      update: async () => null
    }
    store = new MercuryProposalStore(join(dir, 'proposals.db'))
    const operations = [mercuryBotUpdate(port)]
    const proposals = new MercuryProposalService({
      store,
      operations,
      hold: () => new Promise(() => {}),
      actorPermitted: () => true
    })
    const gate = {
      invoke: async (sessionId: string, call: { verb: string }) => ({
        result: { sessionId, verb: call.verb }
      })
    }
    const sources = { reads: [mercuryBotRead(port)], operations, proposals, gate }
    catalogs = new Map([
      ['avatar', mercuryToolCatalog('avatar', sources)],
      ['bot', mercuryToolCatalog('bot', sources)]
    ])
    turns = new MercuryToolTurns()
    busy = []
    live = new Map([
      ['avatar-chat', { slot: AVATAR_SLOT, scope: 'propose' }],
      ['bot-chat', { slot: BOT_SLOT, scope: 'propose' }]
    ])
    bridge = new MercuryMcpBridge({
      tools: (role) => catalogs.get(role) ?? [],
      turns,
      resolveSession: (sessionId) => live.get(sessionId) ?? null,
      slotKey,
      busyChats: () => busy
    })
    await bridge.start()
  })

  afterEach(async () => {
    await bridge.close()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })

  async function connected(role: MercuryToolRole): Promise<Client> {
    const endpoint = client(
      bridge.endpoint(role === 'avatar' ? 'avatar-profile' : 'bot-profile', role)
    )
    await endpoint.rpc('initialize', { protocolVersion: '2025-06-18' })
    return endpoint
  }

  it('refuses a wrong token, another endpoint, a browser origin, and an unknown MCP session', async () => {
    const avatar = client(bridge.endpoint('avatar-profile', 'avatar'))
    const bot = client(bridge.endpoint('bot-profile', 'bot'))
    const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }
    expect((await client({ ...avatar, token: bot.token }).post(init)).status).toBe(401)
    expect((await client({ ...avatar, token: 'not-a-token' }).post(init)).status).toBe(401)
    expect((await avatar.post(init, { origin: 'https://example.com' })).status).toBe(403)
    expect(
      (await client({ ...avatar, url: `${avatar.url.slice(0, -4)}0000` }).post(init)).status
    ).toBe(401)
    avatar.session = 'made-up'
    expect(
      (await avatar.post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })).status
    ).toBe(404)
  })

  it('rejects malformed JSON, invalid requests and oversized bodies', async () => {
    const avatar = await connected('avatar')
    const bad = await avatar.post('{not json')
    expect(bad.status).toBe(400)
    expect(await bad.json()).toMatchObject({ error: { code: -32700 } })
    const invalid = await avatar.post({ id: 1, method: 'tools/list' })
    expect(await invalid.json()).toMatchObject({ error: { code: -32600 } })
    expect((await avatar.post('x'.repeat(1024 * 1024 + 1))).status).toBe(413)
    expect(await avatar.rpc('tools/call', { arguments: {} })).toMatchObject({
      error: { code: -32602 }
    })
  })

  it('lists only the role catalog: no write verb, and no avatar-only tool for a bot', async () => {
    const avatarTools = toolNames(await (await connected('avatar')).rpc('tools/list'))
    const botTools = toolNames(await (await connected('bot')).rpc('tools/list'))
    expect(avatarTools).toContain('quirky_bot_update_propose')
    expect(avatarTools).toContain('quirky_read_bot_list')
    expect(botTools).not.toContain('quirky_read_bot_list')
    expect(avatarTools.filter((name) => /merge|launch|delete|send/.test(name))).toEqual([])
  })

  it('binds a call to the chat whose turn Quirky dispatched, never to what the call claims', async () => {
    const avatar = await connected('avatar')
    expect(await avatar.call('quirky_read_bot_list', { args: {} })).toMatchObject(
      refused('no_turn')
    )

    turns.begin('avatar-profile', 'avatar-chat', 'turn-1')
    const claimed = await avatar.call('quirky_read_bot_list', {
      args: {},
      sessionId: 'bot-chat',
      role: 'bot'
    })
    expect(claimed).toMatchObject(refused('invalid_args'))
    expect(await avatar.call('quirky_read_bot_list', { args: {} })).toMatchObject({
      ok: true,
      result: { sessionId: 'avatar-chat', verb: 'bot_list' }
    })

    turns.begin('avatar-profile', 'other-chat', 'turn-2')
    expect(await avatar.call('quirky_read_bot_list', { args: {} })).toMatchObject(
      refused('session_ambiguous')
    )
    turns.endSession('other-chat')
    busy = ['avatar-chat', 'recovered-chat']
    expect(await avatar.call('quirky_read_bot_list', { args: {} })).toMatchObject(
      refused('session_ambiguous')
    )
    busy = ['avatar-chat']

    live.delete('avatar-chat')
    expect(await avatar.call('quirky_read_bot_list', { args: {} })).toMatchObject(
      refused('session_revoked')
    )
    live.set('avatar-chat', { slot: BOT_SLOT, scope: 'propose' })
    expect(await avatar.call('quirky_read_bot_list', { args: {} })).toMatchObject(
      refused('session_revoked')
    )
  })

  it('holds read-only and tool-free chats to their scope, and a bot to its own catalog', async () => {
    const bot = await connected('bot')
    turns.begin('bot-profile', 'bot-chat', 'turn-1')
    expect(await bot.call('quirky_read_bot_list', { args: {} })).toMatchObject(
      refused('unknown_tool')
    )
    expect(await bot.call('quirky_bot_get', { botId: 'b2' })).toMatchObject(
      refused('not_permitted')
    )
    expect(await bot.call('quirky_bot_get', {})).toMatchObject({
      ok: true,
      result: { bot: { id: 'b1' }, revision: mercuryBotRevision(BOT) }
    })

    live.set('bot-chat', { slot: BOT_SLOT, scope: 'read' })
    const propose = await bot.call('quirky_bot_update_propose', {
      baseRevision: mercuryBotRevision(BOT),
      name: 'x'
    })
    expect(propose).toMatchObject(refused('scope_refused'))
    expect(await bot.call('quirky_bot_get', {})).toMatchObject({ ok: true })

    live.set('bot-chat', { slot: BOT_SLOT, scope: 'none' })
    expect(await bot.call('quirky_bot_get', {})).toMatchObject(refused('scope_refused'))
    expect(store.pending()).toEqual([])
  })

  it('refuses a malformed proposal without writing one, and keeps the token out of the store', async () => {
    const avatar = await connected('avatar')
    turns.begin('avatar-profile', 'avatar-chat', 'turn-1')
    const malformed = await avatar.call('quirky_bot_update_propose', { botId: 'b1', name: 5 })
    expect(malformed).toMatchObject(refused('invalid_args'))
    expect(store.pending()).toEqual([])
    const made = await avatar.call('quirky_bot_update_propose', {
      botId: 'b1',
      baseRevision: mercuryBotRevision(BOT),
      name: 'Renamed'
    })
    expect(made).toMatchObject({ ok: true, result: { status: 'pending' } })
    expect(readFileSync(join(dir, 'proposals.db')).toString('latin1')).not.toContain(avatar.token)
  })

  it('stops honoring a revoked endpoint', async () => {
    const avatar = await connected('avatar')
    bridge.revoke('avatar-profile')
    expect((await avatar.post({ jsonrpc: '2.0', id: 9, method: 'ping' })).status).toBe(401)
  })
})
