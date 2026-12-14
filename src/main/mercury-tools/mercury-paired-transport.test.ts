// Your paired phone driving a desktop-hosted Mercury supervisor over the real paired transport: a
// QuirkyRuntimeRpcServer with its device registry, E2EE WebSocket pairing and production
// dispatcher. The phone's send is marked yours by the real `agentSession.send` handler, the turn's
// proposal reaches the real bridge over loopback, and the phone answers the floor's verified hold
// on the host's ask registry. Only the structured host behind `agentSession.send` is a stub.

import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_VERIFIED_HOLD_CAPABILITY } from '../../shared/avatar/avatar-capability'
import type { BotDefinition } from '../../shared/bots/bot-types'
import { pairedRuntimeConnectionFromOffer } from '../../shared/paired-runtime-connection'
import { parsePairingCode, type PairingOffer } from '../../shared/pairing'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../shared/protocol-version'
import { sendRemoteRuntimeRequest } from '../../shared/remote-runtime-client'
import { holdForYou } from '../avatar/avatar-floor-hold'
import { createAskAttachedSurfaceRoster } from '../fork-ask-question-tool/ask-attached-surface-roster'
import { AskDb } from '../fork-ask-question-tool/ask-db'
import { AskRegistry } from '../fork-ask-question-tool/ask-registry'
import { createAskWaitConcurrencyGate } from '../fork-ask-question-tool/ask-wait-concurrency-gate'
import {
  bindDurableDispatchOrigins,
  type DurableDispatchOrigins
} from '../mercury/__fixtures__/durable-dispatch-origins'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import type * as MercuryProfilesHost from '../mercury/mercury-profiles-host'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { QuirkyRuntimeRpcServer } from '../runtime/runtime-rpc'
import {
  authenticateMobileWsSession,
  createEncryptedWsResponseReader,
  sendEncryptedWsRequest,
  waitForWsClose,
  type AuthenticatedMobileWs
} from '../runtime/runtime-rpc-mobile-ws-test-harness'
import { makeStore } from '../runtime/runtime-rpc-worktree-store-fixtures'
import {
  envelope,
  hostStub,
  sendParams
} from '../runtime/rpc/methods/structured-agent-session-rpc.test-fixture'
import { mercuryBotRead, mercuryBotRevision, mercuryBotUpdate } from './mercury-bot-resource'
import { MercuryMcpBridge } from './mercury-mcp-bridge'
import { MercuryProposalService } from './mercury-proposal-service'
import { MercuryProposalStore } from './mercury-proposal-store'
import { MercuryToolBindings } from './mercury-tool-bindings'
import { mercuryScopedTools, mercuryToolCatalog } from './mercury-tool-catalog'
import { MercuryToolTurns } from './mercury-tool-turns'

vi.mock('../git/worktree', () => ({
  listWorktrees: vi.fn().mockResolvedValue([]),
  listWorktreesStrict: vi.fn().mockResolvedValue([])
}))
// owner marks are made only on a host that runs Mercury profiles; this server is that host
vi.mock('../mercury/mercury-profiles-host', async (importOriginal) => ({
  ...(await importOriginal<typeof MercuryProfilesHost>()),
  getMercuryProfiles: () => ({ quirkyProfileId: 'qp' })
}))

const CHAT = 'avatar-chat'
const PROFILE = 'avatar-profile'
const SLOT: MercuryProfileSlot = { quirkyProfileId: 'qp', role: 'avatar' }
const DIGEST = `sha256:${'a'.repeat(64)}`
const CAPABILITIES = [AVATAR_VERIFIED_HOLD_CAPABILITY, STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
const YES = { allow: { value: true, source: 'input' } }
const REPLY_MS = 10_000

type Phone = {
  session: AuthenticatedMobileWs
  request(method: string, params: unknown): Promise<Record<string, unknown>>
  close(): Promise<void>
}

function field(value: unknown, ...path: string[]): unknown {
  let current = value
  for (const key of path) {
    current =
      typeof current === 'object' && current !== null ? Reflect.get(current, key) : undefined
  }
  return current
}

function operationId(): string {
  return `${Date.now()}-${randomBytes(16).toString('hex')}`
}

describe('a paired phone driving a desktop-hosted Mercury supervisor', () => {
  const cleanups: (() => Promise<void> | void)[] = []
  let server: QuirkyRuntimeRpcServer
  let registry: AskRegistry
  let askDb: AskDb
  let store: MercuryProposalStore
  let turns: MercuryToolTurns
  let bridge: MercuryMcpBridge
  let current: BotDefinition
  let writes: string[]
  let gateway: { call(name: string, args: unknown, turnId: string): Promise<unknown> }
  let origins: DurableDispatchOrigins

  beforeEach(async () => {
    origins = bindDurableDispatchOrigins()
    cleanups.push(() => origins.close())
    const userDataPath = mkdtempSync(join(tmpdir(), 'mercury-paired-transport-'))
    cleanups.push(() => rmSync(userDataPath, { recursive: true, force: true }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture store carries the surface these RPCs read, as in the sibling WebSocket tests.
    const runtime = new QuirkyRuntimeService(makeStore() as never)
    askDb = new AskDb(':memory:')
    registry = new AskRegistry(askDb)
    vi.spyOn(runtime, 'getAskServices').mockReturnValue({
      db: askDb,
      registry,
      roster: createAskAttachedSurfaceRoster({ hasLocalRendererWindow: () => false }),
      waitGate: createAskWaitConcurrencyGate(),
      resolvePaneClosed: (paneKey) => registry.resolvePaneClosed(paneKey)
    })
    server = new QuirkyRuntimeRpcServer({ runtime, userDataPath, enableWebSocket: true, wsPort: 0 })
    await server.start()
    cleanups.push(() => server.stop())
    setStructuredAgentSessionHost(hostStub())
    cleanups.push(() => setStructuredAgentSessionHost(null))

    writes = []
    current = {
      id: 'b1',
      name: 'Scout',
      instructions: 'Watch the queue.',
      channels: ['home'],
      schedule: null,
      template: null,
      model: null,
      paused: false,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null
    }
    const port = {
      get: (botId: string) => (botId === current.id ? current : null),
      update: async (
        botId: string,
        patch: Partial<BotDefinition>,
        _record: Record<string, unknown>,
        guard: (bot: BotDefinition) => void
      ) => {
        guard(current)
        current = { ...current, ...patch, updatedAt: current.updatedAt + 1 }
        writes.push(botId)
        return current
      },
      offerInstructions: async () => false
    }
    store = new MercuryProposalStore(join(userDataPath, 'proposals.db'))
    const operations = [mercuryBotUpdate(port)]
    const proposals = new MercuryProposalService({
      store,
      operations,
      hold: (input, signal) => holdForYou(registry, input, signal),
      actorPermitted: () => true
    })
    cleanups.push(() => {
      proposals.close()
      store.close()
      askDb.close()
    })
    const tools = mercuryToolCatalog('avatar', {
      gate: null,
      reads: [mercuryBotRead(port)],
      operations,
      proposals
    })
    turns = new MercuryToolTurns()
    const bindings = new MercuryToolBindings()
    bridge = new MercuryMcpBridge({
      tools: () => tools,
      turns,
      bindings,
      resolveSession: (chatKey) => (chatKey === CHAT ? { slot: SLOT, scope: 'propose' } : null),
      slotKey: () => PROFILE
    })
    await bridge.start()
    cleanups.push(() => bridge.close())
    const capability = randomBytes(32).toString('base64url')
    bindings.register(capability, {
      profileKey: PROFILE,
      role: 'avatar',
      slot: SLOT,
      mercurySessionId: 'owner-session',
      chatKey: CHAT,
      scope: 'propose',
      policyDigest: DIGEST,
      tools: new Set(mercuryScopedTools(tools, 'propose').map((tool) => tool.name))
    })
    bindings.activate(capability)
    gateway = await ownerGateway(capability)
  })

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
    vi.restoreAllMocks()
  })

  /** The bound owner's MCP connection to the bridge, on loopback. */
  async function ownerGateway(capability: string) {
    const endpoint = bridge.endpoint(PROFILE, 'avatar', 'owner-instance-1')
    let session: string | null = null
    let id = 0
    const post = async (method: string, params: unknown, extra: Record<string, string> = {}) => {
      const response = await fetch(endpoint.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${endpoint.token}`,
          'mercury-session': 'owner-session',
          'mercury-policy-digest': DIGEST,
          'mercury-session-capability': capability,
          ...(session === null ? {} : { 'mcp-session-id': session }),
          ...extra
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: (id += 1), method, params })
      })
      if (method === 'initialize') {
        session = response.headers.get('mcp-session-id')
      }
      return response.json()
    }
    await post('initialize', { protocolVersion: '2025-06-18' })
    return {
      call: async (name: string, args: unknown, turnId: string) => {
        const reply = await post(
          'tools/call',
          { name, arguments: args },
          {
            'mercury-turn': turnId,
            'mercury-call': randomBytes(16).toString('hex'),
            'mercury-call-origin': 'interactive'
          }
        )
        const text = field(reply, 'result', 'content', '0', 'text')
        return typeof text === 'string' ? JSON.parse(text) : reply
      }
    }
  }

  function pair(
    scope: 'mobile' | 'runtime',
    name: string
  ): PairingOffer & { pairedDeviceId: string; url: string } {
    const offer = server.createPairingOffer({ address: '127.0.0.1', name, scope })
    if (!offer.available) {
      throw new Error('pairing unavailable')
    }
    const parsed = parsePairingCode(offer.pairingUrl)
    if (!parsed?.pairedDeviceId) {
      throw new Error('pairing code names no device')
    }
    return { ...parsed, pairedDeviceId: parsed.pairedDeviceId, url: offer.pairingUrl }
  }

  /** Connects the phone over E2EE and declares what it renders, as the app does on connect. */
  async function connectPhone(url: string): Promise<Phone> {
    const session = await authenticateMobileWsSession(url)
    const reader = createEncryptedWsResponseReader(session)
    let requests = 0
    const request = (method: string, params: unknown) => {
      const id = `phone-${(requests += 1)}`
      sendEncryptedWsRequest(session, { id, method, params })
      return Promise.race([
        reader.next(id),
        waitForWsClose(session.ws).then(() => ({ closed: true })),
        new Promise<Record<string, unknown>>((_resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`no reply to ${method}`)), REPLY_MS)
          timer.unref?.()
        })
      ])
    }
    const declared = await request('runtime.clientCapabilities.update', {
      clientCapabilities: CAPABILITIES
    })
    expect(declared).toMatchObject({ ok: true })
    const close = async () => {
      reader.dispose()
      session.ws.close()
      await waitForWsClose(session.ws)
    }
    cleanups.push(close)
    return { session, request, close }
  }

  /** A paired desktop client: the product's own paired-runtime request path. */
  function desktopRequest(desktop: PairingOffer, method: string, params: unknown) {
    return sendRemoteRuntimeRequest(
      pairedRuntimeConnectionFromOffer(desktop),
      method,
      params,
      REPLY_MS,
      undefined,
      undefined,
      CAPABILITIES
    )
  }

  /** Sends a message to the chat as `send` does, then admits its turn with the origin it was
   *  marked with, claimed once by the id the host dispatches it under, as the adapter does. */
  async function sendTurn(
    send: (method: string, params: unknown) => Promise<unknown>,
    turnId: string
  ): Promise<void> {
    const clientOperationId = operationId()
    await send(
      'agentSession.send',
      sendParams({ envelope: envelope({ sessionId: CHAT, clientOperationId }) })
    )
    turns.admit(CHAT, turnId, origins.claim(CHAT, clientOperationId, 'hi'))
  }

  function proposeRename(name: string, turnId: string) {
    return gateway.call(
      'quirky_bot_update_propose',
      { botId: 'b1', baseRevision: mercuryBotRevision(current), name },
      turnId
    )
  }

  async function heldCard(proposalId: string): Promise<string> {
    let askId: string | undefined
    await vi.waitFor(() => {
      askId = askDb
        .listPending()
        .find((row) => row.request_id.endsWith(`mercury-${proposalId}`))?.ask_id
      expect(askId).toBeDefined()
    })
    return askId ?? ''
  }

  it("proposes from your phone's turn, and its one approval applies once across a reconnect", async () => {
    const phoneOffer = pair('mobile', 'phone')
    const desktop = pair('runtime', 'paired Mac')
    const phone = await connectPhone(phoneOffer.url)
    await sendTurn(phone.request, 'turn-phone')

    expect(await gateway.call('quirky_bot_get', { botId: 'b1' }, 'turn-phone')).toMatchObject({
      ok: true
    })
    const made = await proposeRename('Renamed', 'turn-phone')
    expect(made).toMatchObject({ ok: true, result: { status: 'pending' } })
    const proposalId = String(field(made, 'result', 'proposalId'))
    const askId = await heldCard(proposalId)
    const answer = { askId, answers: YES, skipped: [] }

    expect(await desktopRequest(desktop, 'ask.answer', answer)).toMatchObject({ ok: false })
    expect(store.get(proposalId)?.status).toBe('pending')

    expect(await phone.request('ask.answer', answer)).toMatchObject({
      ok: true,
      result: { committed: true }
    })
    await vi.waitFor(() => expect(store.get(proposalId)?.status).toBe('applied'))

    // the reply was lost with the connection; the phone reconnects and sends its answer again
    await phone.close()
    const again = await connectPhone(phoneOffer.url)
    expect(await again.request('ask.answer', answer)).toMatchObject({
      ok: true,
      result: { committed: false }
    })
    expect(writes).toEqual(['b1'])
    expect(current.name).toBe('Renamed')
  })

  it("never lets a paired desktop client's turn, or a turn that ended, propose", async () => {
    const desktop = pair('runtime', 'paired Mac')
    await sendTurn((method, params) => desktopRequest(desktop, method, params), 'turn-desktop')

    expect(await gateway.call('quirky_bot_get', { botId: 'b1' }, 'turn-desktop')).toMatchObject({
      ok: true
    })
    expect(await proposeRename('From the Mac', 'turn-desktop')).toMatchObject({
      ok: false,
      error: { code: 'origin_unconfirmed' }
    })

    const phone = await connectPhone(pair('mobile', 'phone').url)
    await sendTurn(phone.request, 'turn-ended')
    turns.end(CHAT, 'turn-ended')
    expect(await proposeRename('Too late', 'turn-ended')).toMatchObject({
      ok: false,
      error: { code: 'no_turn' }
    })
    expect(store.pending()).toEqual([])
    expect(writes).toEqual([])
  })

  it('refuses a revoked phone, even on the socket it already opened', async () => {
    const phoneOffer = pair('mobile', 'phone')
    const phone = await connectPhone(phoneOffer.url)
    await sendTurn(phone.request, 'turn-phone')
    const made = await proposeRename('Renamed', 'turn-phone')
    const proposalId = String(field(made, 'result', 'proposalId'))
    const askId = await heldCard(proposalId)

    expect(server.getDeviceRegistry()?.removeDevice(phoneOffer.pairedDeviceId)).toBe(true)

    const refused = await phone.request('ask.answer', { askId, answers: YES, skipped: [] })
    expect(field(refused, 'ok') === true).toBe(false)
    expect(store.get(proposalId)?.status).toBe('pending')
    expect(askDb.listPending().map((row) => row.ask_id)).toContain(askId)
    expect(writes).toEqual([])
  })
})
