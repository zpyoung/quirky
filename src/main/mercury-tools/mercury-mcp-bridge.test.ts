import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BotDefinition } from '../../shared/bots/bot-types'
import { createGateHarness, REMOTE_HOST } from '../avatar/avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID } from '../avatar/avatar-rpc-port'
import type { MercuryDispatchOrigin } from '../mercury/mercury-dispatch-origins'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import {
  mercuryBotInstructions,
  mercuryBotRead,
  mercuryBotRevision,
  mercuryBotUpdate
} from './mercury-bot-resource'
import { MercuryMcpBridge, type MercuryLiveSession } from './mercury-mcp-bridge'
import { MercuryProposalService } from './mercury-proposal-service'
import { MercuryProposalStore } from './mercury-proposal-store'
import { MercuryToolBindings } from './mercury-tool-bindings'
import {
  mercuryScopedTools,
  mercuryToolCatalog,
  type MercuryBridgeTool
} from './mercury-tool-catalog'
import type { MercuryToolRole, MercuryToolScope } from './mercury-tool-contract'
import { MercuryToolTurns } from './mercury-tool-turns'

const AVATAR_SLOT: MercuryProfileSlot = { quirkyProfileId: 'qp', role: 'avatar' }
const BOT_SLOT: MercuryProfileSlot = { quirkyProfileId: 'qp', role: 'bot', botId: 'b1' }
const PROFILE: Record<MercuryToolRole, string> = { avatar: 'avatar-profile', bot: 'bot-profile' }
const DIGEST = `sha256:${'a'.repeat(64)}`

function slotKey(slot: MercuryProfileSlot): string {
  return slot.role === 'bot' && slot.botId === 'b1' ? PROFILE.bot : PROFILE.avatar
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

function refused(code: string): { ok: false; error: { code: string } } {
  return { ok: false, error: { code } }
}

function callId(): string {
  return randomBytes(16).toString('hex')
}

/** One gateway connection to the bridge, sending what mcp-session-binding-v1 sends. */
class FakeGateway {
  session: string | null = null
  private id = 0

  constructor(
    readonly url: string,
    readonly token: string,
    readonly headers: Record<string, string>
  ) {}

  post(body: unknown, extra: Record<string, string> = {}): Promise<Response> {
    return fetch(this.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.token}`,
        ...this.headers,
        ...(this.session === null ? {} : { 'mcp-session-id': this.session }),
        ...extra
      },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    })
  }

  /** The JSON reply, or the status of a refusal that has no body. */
  async rpc(method: string, params: unknown = {}, extra: Record<string, string> = {}) {
    const response = await this.post({ jsonrpc: '2.0', id: (this.id += 1), method, params }, extra)
    if (method === 'initialize') {
      this.session = response.headers.get('mcp-session-id')
    }
    return response.headers.get('content-type') === 'application/json'
      ? response.json()
      : response.status
  }

  async call(name: string, args: unknown, turn: Record<string, string>): Promise<unknown> {
    return toolOutput(await this.rpc('tools/call', { name, arguments: args }, turn))
  }
}

describe('MercuryMcpBridge', () => {
  let dir = ''
  let bridge: MercuryMcpBridge
  let turns: MercuryToolTurns
  let bindings: MercuryToolBindings
  let live: Map<string, MercuryLiveSession>
  let store: MercuryProposalStore
  let catalogs: Map<MercuryToolRole, MercuryBridgeTool[]>
  let sources: Parameters<typeof mercuryToolCatalog>[1]

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'mercury-bridge-'))
    const port = {
      get: (botId: string) => (botId === 'b1' ? BOT : null),
      update: async () => null,
      offerInstructions: async () => false
    }
    store = new MercuryProposalStore(join(dir, 'proposals.db'))
    const operations = [mercuryBotUpdate(port), mercuryBotInstructions(port)]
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
    sources = { reads: [mercuryBotRead(port)], operations, proposals, gate }
    catalogs = new Map([
      ['avatar', mercuryToolCatalog('avatar', sources)],
      ['bot', mercuryToolCatalog('bot', sources)]
    ])
    turns = new MercuryToolTurns()
    bindings = new MercuryToolBindings()
    live = new Map([
      ['avatar-chat', { slot: AVATAR_SLOT, scope: 'propose' }],
      ['bot-chat', { slot: BOT_SLOT, scope: 'propose' }]
    ])
    bridge = new MercuryMcpBridge({
      tools: (role) => catalogs.get(role) ?? [],
      turns,
      bindings,
      resolveSession: (chatKey) => live.get(chatKey) ?? null,
      slotKey
    })
    await bridge.start()
  })

  afterEach(async () => {
    await bridge.close()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })

  function register(
    capability: string,
    role: MercuryToolRole,
    scope: MercuryToolScope,
    chatKey: string
  ) {
    const tools = mercuryScopedTools(catalogs.get(role) ?? [], scope)
    return bindings.register(capability, {
      profileKey: PROFILE[role],
      role,
      slot: role === 'bot' ? BOT_SLOT : AVATAR_SLOT,
      mercurySessionId: `owner-${chatKey}`,
      chatKey,
      scope,
      policyDigest: DIGEST,
      tools: new Set(tools.map((tool) => tool.name))
    })
  }

  /** Registers a bind the way the binder does, proven unless asked, and connects as its gateway. */
  async function bound(
    role: MercuryToolRole,
    scope: MercuryToolScope,
    proven = true
  ): Promise<{ gateway: FakeGateway; capability: string }> {
    const chatKey = `${role}-chat`
    const capability = randomBytes(32).toString('base64url')
    expect(register(capability, role, scope, chatKey)).toBe(true)
    if (proven) {
      bindings.activate(capability)
    }
    const endpoint = bridge.endpoint(PROFILE[role], role, 'owner-instance-1')
    const gateway = new FakeGateway(endpoint.url, endpoint.token, {
      'mercury-session': `owner-${chatKey}`,
      'mercury-policy-digest': DIGEST,
      'mercury-session-capability': capability
    })
    await gateway.rpc('initialize', { protocolVersion: '2025-06-18' })
    return { gateway, capability }
  }

  /** An admitted turn Quirky recorded you sending, unless `origin` says otherwise. */
  function turn(
    chatKey: string,
    turnId = 'turn-1',
    origin: MercuryDispatchOrigin | null = { kind: 'owner' }
  ): Record<string, string> {
    turns.admit(chatKey, turnId, origin)
    return {
      'mercury-turn': turnId,
      'mercury-call': callId(),
      'mercury-call-origin': 'interactive'
    }
  }

  it('refuses a wrong token, a browser origin, and any request without its binding headers', async () => {
    const { gateway } = await bound('avatar', 'propose')
    const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }
    const as = (headers: Record<string, string>, token = gateway.token) =>
      new FakeGateway(gateway.url, token, headers).post(init)
    expect((await as(gateway.headers, 'bm90LWl0')).status).toBe(401)
    expect((await gateway.post(init, { origin: 'https://example.com' })).status).toBe(403)
    for (const name of Object.keys(gateway.headers)) {
      const without = Object.fromEntries(
        Object.entries(gateway.headers).filter(([key]) => key !== name)
      )
      expect((await as(without)).status, name).toBe(403)
    }
    const swapped = (overrides: Record<string, string>) => as({ ...gateway.headers, ...overrides })
    expect((await swapped({ 'mercury-session-capability': 'made-up' })).status).toBe(403)
    expect((await swapped({ 'mercury-session': 'owner-bot-chat' })).status).toBe(403)
    expect((await swapped({ 'mercury-policy-digest': `sha256:${'b'.repeat(64)}` })).status).toBe(
      403
    )
    const bot = await bound('bot', 'propose')
    expect((await swapped(bot.gateway.headers)).status).toBe(403)
  })

  it('rejects malformed JSON, invalid requests and oversized bodies', async () => {
    const { gateway } = await bound('avatar', 'propose')
    expect(await (await gateway.post('{not json')).json()).toMatchObject({
      error: { code: -32700 }
    })
    expect(await (await gateway.post({ id: 1, method: 'tools/list' })).json()).toMatchObject({
      error: { code: -32600 }
    })
    expect((await gateway.post('x'.repeat(1024 * 1024 + 1))).status).toBe(413)
    expect(await gateway.rpc('tools/call', { arguments: {} })).toMatchObject({
      error: { code: -32602 }
    })
  })

  it('lists only what the binding granted: no propose tool for a read-only chat', async () => {
    const read = await bound('bot', 'read')
    const names = toolNames(await read.gateway.rpc('tools/list'))
    expect(names).toContain('quirky_bot_get')
    expect(names.filter((name) => name.endsWith('_propose'))).toEqual([])
    expect(names).not.toContain('quirky_read_bot_list')
    const avatar = toolNames(await (await bound('avatar', 'propose')).gateway.rpc('tools/list'))
    expect(avatar).toContain('quirky_bot_update_propose')
    expect(avatar).toContain('quirky_read_bot_list')
  })

  it('serves discovery but no effect before the owner proves the binding', async () => {
    const { gateway, capability } = await bound('avatar', 'propose', false)
    expect(toolNames(await gateway.rpc('tools/list'))).toContain('quirky_read_bot_list')
    const read = (turnId: string) =>
      gateway.call('quirky_read_bot_list', { args: {} }, turn('avatar-chat', turnId))
    expect(await read('turn-1')).toMatchObject(refused('session_revoked'))
    bindings.activate(capability)
    expect(await read('turn-2')).toMatchObject({
      ok: true,
      result: { sessionId: 'avatar-chat', verb: 'bot_list' }
    })
  })

  it('acts only for an admitted turn of the bound chat, once per call id', async () => {
    const { gateway } = await bound('avatar', 'propose')
    const read = (headers: Record<string, string>) =>
      gateway.call('quirky_read_bot_list', { args: {} }, headers)
    expect(await read({})).toMatchObject(refused('no_turn'))
    const named = (turnId: string) => ({
      'mercury-turn': turnId,
      'mercury-call': callId(),
      'mercury-call-origin': 'interactive'
    })
    expect(await read(named('never'))).toMatchObject(refused('no_turn'))
    turns.admit('other-chat', 'turn-9', { kind: 'owner' })
    expect(await read(named('turn-9'))).toMatchObject(refused('no_turn'))
    const once = turn('avatar-chat')
    expect(await read(once)).toMatchObject({ ok: true })
    expect(await read(once)).toMatchObject(refused('session_revoked'))
    turns.end('avatar-chat', 'turn-1')
    expect(await read(named('turn-1'))).toMatchObject(refused('no_turn'))
  })

  it('waits for the exact receipt of a send still in flight, and for no other turn', async () => {
    const { gateway } = await bound('avatar', 'propose')
    const headers = (turnId: string) => ({
      'mercury-turn': turnId,
      'mercury-call': callId(),
      'mercury-call-origin': 'interactive'
    })
    const done = turns.submitting('avatar-chat')
    const late = gateway.call('quirky_read_bot_list', { args: {} }, headers('turn-late'))
    setTimeout(() => {
      turns.admit('avatar-chat', 'turn-late', { kind: 'owner' })
      done()
    }, 50)
    expect(await late).toMatchObject({ ok: true })

    const settled = turns.submitting('avatar-chat')
    const missing = gateway.call('quirky_read_bot_list', { args: {} }, headers('turn-missing'))
    setTimeout(() => {
      turns.admit('avatar-chat', 'turn-other', { kind: 'owner' })
      settled()
    }, 50)
    expect(await missing).toMatchObject(refused('no_turn'))
  })

  it('lets only a turn you started propose, whatever the chat scope', async () => {
    const { gateway } = await bound('bot', 'propose')
    const unattended = { ...turn('bot-chat'), 'mercury-call-origin': 'unattended' }
    const args = { baseRevision: mercuryBotRevision(BOT), name: 'x' }
    expect(await gateway.call('quirky_bot_update_propose', args, unattended)).toMatchObject(
      refused('scope_refused')
    )
    expect(
      await gateway.call('quirky_bot_get', {}, { ...unattended, 'mercury-call': callId() })
    ).toMatchObject({ ok: true, result: { bot: { id: 'b1' } } })
    expect(
      await gateway.call('quirky_bot_get', { botId: 'b2' }, turn('bot-chat', 'turn-2'))
    ).toMatchObject(refused('not_permitted'))
    expect(store.pending()).toEqual([])
  })

  it('lets a turn propose only when Quirky recorded you sending it, whatever the owner claims', async () => {
    const { gateway } = await bound('avatar', 'propose')
    const args = { botId: 'b1', baseRevision: mercuryBotRevision(BOT), name: 'x' }
    const unattended: MercuryDispatchOrigin = {
      kind: 'unattended',
      actor: 'avatar',
      reason: 'wake',
      assignmentId: null,
      budgetRef: null
    }
    for (const [turnId, origin] of [
      ['turn-unmarked', null],
      ['turn-wake', unattended]
    ] as const) {
      const claimed = turn('avatar-chat', turnId, origin)
      expect(await gateway.call('quirky_bot_update_propose', args, claimed), turnId).toMatchObject(
        refused('origin_unconfirmed')
      )
      expect(
        await gateway.call(
          'quirky_bot_get',
          { botId: 'b1' },
          { ...claimed, 'mercury-call': callId() }
        )
      ).toMatchObject({ ok: true })
    }
    expect(store.pending()).toEqual([])
    const yours = { ...turn('avatar-chat', 'turn-yours'), 'mercury-call-origin': 'delegated' }
    expect(await gateway.call('quirky_bot_update_propose', args, yours)).toMatchObject(
      refused('scope_refused')
    )
    expect(
      await gateway.call('quirky_bot_update_propose', args, turn('avatar-chat', 'turn-yours-2'))
    ).toMatchObject({ ok: true, result: { status: 'pending' } })
  })

  it('reads a workspace on a paired host from that host through the real gate, never from this one', async () => {
    const avatar = createGateHarness()
    avatar.session.sessionId = 'avatar-chat'
    catalogs.set('avatar', mercuryToolCatalog('avatar', { ...sources, gate: avatar.gate }))
    const { gateway } = await bound('avatar', 'read')
    const list = (turnId: string, host?: string) =>
      gateway.call(
        'quirky_read_worktree_list',
        { args: {}, ...(host === undefined ? {} : { host }) },
        turn('avatar-chat', turnId)
      )

    expect(await list('turn-remote', REMOTE_HOST)).toMatchObject({ ok: true })
    expect(await list('turn-unpaired', 'runtime:not-paired')).toMatchObject(
      refused('host_not_paired')
    )
    expect(await list('turn-local')).toMatchObject({ ok: true })
    expect(
      avatar.rpc.calls
        .filter((entry) => entry.method === 'worktree.list')
        .map((entry) => entry.hostId)
    ).toEqual([REMOTE_HOST, AVATAR_LOCAL_HOST_ID])
  })

  it('narrows to what the chat may do now, and refuses ungranted tools and identity claims', async () => {
    const { gateway } = await bound('bot', 'propose')
    expect(
      await gateway.call('quirky_read_bot_list', { args: {} }, turn('bot-chat', 'turn-a'))
    ).toMatchObject(refused('unknown_tool'))
    const avatar = await bound('avatar', 'propose')
    expect(
      await avatar.gateway.call(
        'quirky_read_bot_list',
        { args: {}, sessionId: 'bot-chat', role: 'bot' },
        turn('avatar-chat', 'turn-b')
      )
    ).toMatchObject(refused('invalid_args'))
    live.set('bot-chat', { slot: BOT_SLOT, scope: 'read' })
    expect(
      await gateway.call(
        'quirky_bot_update_propose',
        { baseRevision: mercuryBotRevision(BOT), name: 'x' },
        turn('bot-chat', 'turn-c')
      )
    ).toMatchObject(refused('scope_refused'))
    live.delete('bot-chat')
    expect(await gateway.call('quirky_bot_get', {}, turn('bot-chat', 'turn-d'))).toMatchObject(
      refused('session_revoked')
    )
  })

  it('drops a binding when a newer bind of the chat is proven, the chat ends or the profile goes', async () => {
    const first = await bound('avatar', 'propose')
    const second = await bound('avatar', 'propose')
    expect(await first.gateway.rpc('tools/list')).toBe(403)
    expect(toolNames(await second.gateway.rpc('tools/list')).length).toBeGreaterThan(0)
    bindings.revokeChat('avatar-chat')
    expect(await second.gateway.rpc('tools/list')).toBe(403)
    expect(register(second.capability, 'avatar', 'propose', 'avatar-chat')).toBe(false)
    const bot = await bound('bot', 'propose')
    bridge.revoke(PROFILE.bot)
    expect(await bot.gateway.rpc('tools/list')).toBe(401)
  })

  it('refuses a malformed proposal without writing one, and keeps secrets out of the store', async () => {
    const { gateway, capability } = await bound('avatar', 'propose')
    const malformed = await gateway.call(
      'quirky_bot_update_propose',
      { botId: 'b1', name: 5 },
      turn('avatar-chat', 'turn-x')
    )
    expect(malformed).toMatchObject(refused('invalid_args'))
    expect(store.pending()).toEqual([])
    const made = await gateway.call(
      'quirky_bot_update_propose',
      { botId: 'b1', baseRevision: mercuryBotRevision(BOT), name: 'Renamed' },
      turn('avatar-chat', 'turn-y')
    )
    expect(made).toMatchObject({ ok: true, result: { status: 'pending' } })
    const saved = readFileSync(join(dir, 'proposals.db')).toString('latin1')
    expect(saved).not.toContain(gateway.token)
    expect(saved).not.toContain(capability)
  })
})
