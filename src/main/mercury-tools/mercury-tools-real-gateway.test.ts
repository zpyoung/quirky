// Quirky's tool bridge against real Mercury owners and a deterministic loopback model. The protocol
// cases run through the runtime manager on the build CI names in MERCURY_REAL_GATEWAY_PIN, which
// has all nine refusals and binds MCP sessions. Older pinned builds lack refusals, so the manager
// refuses them; they run directly here only to show a chat on them gets no tool. Only the
// no-secret CI job sets these variables; elsewhere every suite skips.

import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BotDefinition } from '../../shared/bots/bot-types'
import type { AvatarFloorOutcome } from '../avatar/avatar-floor-hold'
import { FakeMercuryModel } from '../mercury/__fixtures__/fake-mercury-model'
import {
  PIN,
  readGatewayBuildPin,
  type MercuryGatewayBuildPin
} from '../mercury/__fixtures__/mercury-real-gateway-inputs'
import type { MercuryChatBinder } from '../mercury/mercury-chat-contract'
import {
  bindDurableDispatchOrigins,
  type DurableDispatchOrigins
} from '../mercury/__fixtures__/durable-dispatch-origins'
import { mercuryDigest, mercuryPolicyDocument } from '../mercury/mercury-execution-policy'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import {
  MERCURY_MCP_ENDPOINT_FILE,
  mercuryProfileKey,
  mercuryProfilePaths
} from '../mercury/mercury-profile-store'
import type * as MercuryProfilesHost from '../mercury/mercury-profiles-host'
import type { MercuryChat } from '../mercury/mercury-session-chat'
import type { RpcDispatchStreamingOptions } from '../runtime/rpc/dispatcher-stream-options'
import { markMercuryOwnerSend } from '../runtime/rpc/methods/mercury-owner-send-origin'
import { MercuryRuntimeUnavailableError } from '../mercury/mercury-runtime-manager'
import { resolveRpcCallerIdentity } from '../runtime/rpc/rpc-caller-identity'
import { mercuryIncompatibilityText } from '../../shared/mercury-runtime'
import {
  managerVerdict,
  startDirectOwner,
  startRealOwner,
  until,
  type RealOwnerHarness
} from './__fixtures__/real-gateway-owner'
import {
  mercuryBotInstructions,
  mercuryBotRead,
  mercuryBotRevision,
  mercuryBotUpdate
} from './mercury-bot-resource'
import { MercuryMcpBridge } from './mercury-mcp-bridge'
import { MercuryProposalService } from './mercury-proposal-service'
import { MercuryProposalStore } from './mercury-proposal-store'
import {
  mercuryOwnerBindsToolSessions,
  planMercuryToolBind,
  type MercuryToolBindDeps
} from './mercury-tool-binder'
import { MercuryToolBindings, type MercuryToolBinding } from './mercury-tool-bindings'
import {
  mercuryToolCatalog,
  mercuryToolGrant,
  type MercuryBridgeTool
} from './mercury-tool-catalog'
import type { MercuryToolScope } from './mercury-tool-contract'
import { MercuryToolTurns } from './mercury-tool-turns'

// owner marks are made only on a host that runs Mercury profiles; this suite is that host
vi.mock('../mercury/mercury-profiles-host', async (importOriginal) => ({
  ...(await importOriginal<typeof MercuryProfilesHost>()),
  getMercuryProfiles: () => ({ quirkyProfileId: 'ci' })
}))

/** What your paired phone's socket stamps on the send that starts a turn. */
const PHONE: RpcDispatchStreamingOptions = {
  pairedDeviceId: 'phone-1',
  clientKind: 'mobile',
  callerScope: { kind: 'mobile' }
}
/** A script on the host: its sends are never marked yours. */
const LOCAL_CLI: RpcDispatchStreamingOptions = {}

const COMBINED = process.env.MERCURY_REAL_GATEWAY ?? ''
const LEGACY = process.env.MERCURY_LEGACY_GATEWAY ?? ''
const PAIRED = process.env.MERCURY_PAIRED_GATEWAY ?? ''
const LEGACY_PIN = readGatewayBuildPin('qualified-unsigned-gateway.json')
const PAIRED_PIN = readGatewayBuildPin('paired-session-binding-gateway.json')
const ON_MAC = process.platform === 'darwin'
const ref = (quirkyProfileId: string) =>
  ({ executionHostId: 'ci', quirkyProfileId, role: 'avatar' }) as const

type ToolStack = ReturnType<typeof toolStack>

/** Quirky's side of the tools: bridge, bindings, turns, proposals, a fake gate and one bot. */
function toolStack(root: string, scopes: Map<string, MercuryToolScope>) {
  const turns = new MercuryToolTurns()
  const origins: DurableDispatchOrigins = bindDurableDispatchOrigins()
  const bindings = new MercuryToolBindings()
  // the last capability registered for each chat, so a case can call the bridge as that binding
  const registered = new Map<string, { capability: string; binding: MercuryToolBinding }>()
  const register = bindings.register.bind(bindings)
  bindings.register = (capability, binding) => {
    const ok = register(capability, binding)
    if (ok) {
      registered.set(binding.chatKey, { capability, binding })
    }
    return ok
  }
  const lastTurns = new Map<string, string>()
  const gateCalls: string[] = []
  const holds: ((outcome: AvatarFloorOutcome) => void)[] = []
  const writes: string[] = []
  let current: BotDefinition = {
    id: 'b1',
    name: 'Scout',
    instructions: 'Watch the queue.',
    channels: ['home', 'timers'],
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
  const store = new MercuryProposalStore(join(root, 'proposals.db'))
  const operations = [mercuryBotUpdate(port), mercuryBotInstructions(port)]
  const proposals = new MercuryProposalService({
    store,
    operations,
    hold: () => new Promise((resolve) => holds.push(resolve)),
    actorPermitted: () => true
  })
  const tools: MercuryBridgeTool[] = mercuryToolCatalog('avatar', {
    gate: {
      invoke: async (sessionId, call) => {
        gateCalls.push(`${sessionId}:${call.verb}${call.host === undefined ? '' : `@${call.host}`}`)
        return { result: { who: sessionId, verb: call.verb } }
      }
    },
    reads: [mercuryBotRead(port)],
    operations,
    proposals
  })
  const live = (chatKey: string) => {
    const scope = scopes.get(chatKey)
    const slot: MercuryProfileSlot = {
      quirkyProfileId: chatKey.replace(/-chat$/, ''),
      role: 'avatar'
    }
    return scope === undefined ? null : { slot, scope }
  }
  const slotKey = (slot: MercuryProfileSlot) => mercuryProfileKey(ref(slot.quirkyProfileId))
  const bridge = new MercuryMcpBridge({
    tools: () => tools,
    turns,
    bindings,
    resolveSession: live,
    slotKey
  })
  let revision = 1
  const deps = (mercuryRoot: string): MercuryToolBindDeps => ({
    bridge,
    bindings,
    tools: () => tools,
    session: live,
    slotKey,
    writeEndpoint: (profileKey, endpoint) =>
      writeFile(
        join(mercuryProfilePaths(mercuryRoot, profileKey).dataDir, MERCURY_MCP_ENDPOINT_FILE),
        JSON.stringify(endpoint),
        { mode: 0o600 }
      ),
    nextRevision: () => (revision += 1)
  })
  return {
    turns,
    origins,
    bindings,
    registered,
    lastTurns,
    bridge,
    tools,
    store,
    gateCalls,
    holds,
    writes,
    deps,
    bot: () => current
  }
}

/**
 * One turn Quirky dispatched on `chat` as sent from `from`, answering any native prompt once, as
 * transport only. The send is marked and its mark claimed the way the RPC handler and adapter do.
 */
async function dispatch(
  stack: ToolStack,
  chatKey: string,
  chat: MercuryChat,
  text: string,
  from: RpcDispatchStreamingOptions = PHONE
): Promise<string> {
  const answered = new Set<string>()
  const before = chat.admissions().length
  const clientMessageId = randomUUID()
  markMercuryOwnerSend(
    { caller: resolveRpcCallerIdentity(from), clientKind: from.clientKind },
    { sessionId: chatKey, messageId: clientMessageId, body: { blocks: [{ type: 'text', text }] } }
  )
  const origin = stack.origins.claim(chatKey, clientMessageId, text)
  const done = stack.turns.submitting(chatKey)
  try {
    const sent = await chat.submit(text)
    if (sent.state !== 'admitted') {
      return JSON.stringify({ refusedSend: sent.state })
    }
    stack.turns.admit(chatKey, sent.receipt.admissionId, origin)
    stack.lastTurns.set(chatKey, sent.receipt.admissionId)
  } finally {
    done()
  }
  await until(
    () => {
      for (const prompt of chat.openPrompts()) {
        if (!answered.has(prompt.promptId)) {
          answered.add(prompt.promptId)
          void chat.respondToApproval(prompt.promptId, 'once').catch(() => {})
        }
      }
      return chat.admissions()[before]?.state === 'terminal'
    },
    'the tool turn',
    90_000
  )
  return JSON.stringify(chat.rows().map((row) => row.body))
}

/** A plain MCP client at the bridge, sending `headers` the way the bound owner would. */
async function rawBridge(endpointPath: string, headers: Record<string, string>) {
  const endpoint: unknown = JSON.parse(await readFile(endpointPath, 'utf8'))
  const url = String(Reflect.get(Object(endpoint), 'url'))
  const token = String(Reflect.get(Object(endpoint), 'token'))
  let session: string | null = null
  let id = 0
  const post = async (method: string, params: unknown, extra: Record<string, string> = {}) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        ...headers,
        ...(session === null ? {} : { 'mcp-session-id': session }),
        ...extra
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: (id += 1), method, params })
    })
    if (method === 'initialize') {
      session = response.headers.get('mcp-session-id')
    }
    return response.headers.get('content-type') === 'application/json'
      ? response.json()
      : response.status
  }
  await post('initialize', { protocolVersion: '2025-06-18' })
  return {
    /** The JSON a tool call's text block carries. */
    call: async (name: string, args: unknown, turn: Record<string, string>) => {
      const reply: unknown = await post('tools/call', { name, arguments: args }, turn)
      const content: unknown = Reflect.get(Object(Reflect.get(Object(reply), 'result')), 'content')
      const text: unknown = Array.isArray(content) ? Reflect.get(Object(content[0]), 'text') : null
      return typeof text === 'string' ? JSON.parse(text) : reply
    }
  }
}

/** Owners `start` runs with Quirky's tool stack; `open` attaches one chat on its own profile. */
function realOwners(start: (model: FakeMercuryModel) => Promise<RealOwnerHarness>) {
  const model = new FakeMercuryModel()
  const scopes = new Map<string, MercuryToolScope>()
  let harness: RealOwnerHarness | null = null
  let stack: ToolStack | null = null

  beforeAll(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await model.listen()
    harness = await start(model)
    stack = toolStack(harness.root, scopes)
    await stack.bridge.start()
  }, 180_000)

  afterAll(async () => {
    await harness?.close()
    await stack?.bridge.close()
    stack?.store.close()
    stack?.origins.close()
    await model.close()
    vi.restoreAllMocks()
  }, 60_000)

  const started = () => {
    if (!harness || !stack) {
      throw new Error('the real owners did not start')
    }
    return { harness, stack }
  }

  async function open(
    profile: string,
    scope: MercuryToolScope,
    binder?: MercuryChatBinder
  ): Promise<{ chat: MercuryChat; chatKey: string }> {
    const { harness: owners, stack: tools } = started()
    const chatKey = `${profile}-chat`
    scopes.set(chatKey, scope)
    await owners.prepare(ref(profile))
    const service = owners.service(
      binder ?? ((input) => planMercuryToolBind(tools.deps(owners.mercuryRoot), input))
    )
    const client = await service.client(ref(profile))
    return { chat: await client.chat(chatKey, { title: 'Tools', cwd: owners.workspace }), chatKey }
  }

  return { model, started, open }
}

/** The manager refuses a build that leaves capabilities on before it launches anything. */
async function expectRefusedByManager(binary: string, pin: MercuryGatewayBuildPin): Promise<void> {
  const verdict = await managerVerdict(binary, pin, new FakeMercuryModel())
  expect(verdict.missingRefusals).not.toEqual([])
  expect(verdict.outcome).toBeInstanceOf(MercuryRuntimeUnavailableError)
  expect(verdict.outcome).toMatchObject({
    reason: 'refused-capabilities',
    message: mercuryIncompatibilityText('refused-capabilities')
  })
  expect(verdict.launchChecks).toBe(0)
}

describe.skipIf(LEGACY === '' || !ON_MAC)(
  `Quirky tools on the older ${LEGACY_PIN.generation} owner, which binds no MCP session`,
  () => {
    const run = realOwners((model) => startDirectOwner(LEGACY, LEGACY_PIN, model))

    it('is refused by the manager before any launch', async () => {
      await expectRefusedByManager(LEGACY, LEGACY_PIN)
    }, 120_000)

    it('run directly, binds the empty grant, writes no endpoint and never reaches the bridge', async () => {
      const { chat, chatKey } = await run.open('real-tools', 'propose')
      const { harness, stack } = run.started()
      expect(chat.status.state).toBe('attached')
      const [runtime] = harness.runtimes
      expect(runtime?.mcpSessionBinding).toBeNull()
      expect(runtime && mercuryOwnerBindsToolSessions(runtime)).toBe(false)
      const paths = mercuryProfilePaths(harness.mercuryRoot, mercuryProfileKey(ref('real-tools')))
      expect(existsSync(join(paths.dataDir, MERCURY_MCP_ENDPOINT_FILE))).toBe(false)
      run.model.scriptToolCall('mcp-read', 'mcp__quirky_read_status_get', { args: {} })
      await dispatch(stack, chatKey, chat, '[[mq:mcp-read]] Read the status.')
      expect(stack.gateCalls).toEqual([])
    }, 180_000)

    it('run directly, refuses a bind that carries an MCP session the owner cannot prove', async () => {
      const { harness, stack } = run.started()
      const forced: MercuryChatBinder = async ({ ref: profileRef, chatKey, sessionId, live }) => {
        const profileKey = mercuryProfileKey(profileRef)
        const endpoint = stack.bridge.endpoint(profileKey, 'avatar', live.lease.instanceId)
        await stack.deps(harness.mercuryRoot).writeEndpoint(profileKey, endpoint)
        const grant = mercuryToolGrant('avatar', stack.tools, 50)
        const capability = randomBytes(32).toString('base64url')
        stack.bindings.register(capability, {
          profileKey,
          role: 'avatar',
          slot: { quirkyProfileId: 'real-tools-forced', role: 'avatar' },
          mercurySessionId: sessionId,
          chatKey,
          scope: 'propose',
          policyDigest: mercuryDigest(
            mercuryPolicyDocument(grant, {
              profileId: live.lease.profileId,
              sessionId,
              authorityEpoch: live.lease.authorityEpoch
            })
          ),
          tools: new Set(stack.tools.map((tool) => tool.name))
        })
        return {
          grant,
          mcpSession: { endpoint: endpoint.url, capability },
          settle: (proven) =>
            proven ? stack.bindings.activate(capability) : stack.bindings.revoke(capability)
        }
      }
      await expect(run.open('real-tools-forced', 'propose', forced)).rejects.toThrow()
      expect(stack.gateCalls).toEqual([])
    }, 180_000)
  }
)

describe.skipIf(PAIRED === '' || !ON_MAC)(
  `Quirky tools on the older ${PAIRED_PIN.generation} owner, which lacks refusals`,
  () => {
    const model = new FakeMercuryModel()
    let direct: RealOwnerHarness | null = null

    beforeAll(async () => {
      await model.listen()
    })

    afterAll(async () => {
      await direct?.close()
      await model.close()
    }, 60_000)

    it('is refused by the manager before any launch, though it binds MCP sessions', async () => {
      await expectRefusedByManager(PAIRED, PAIRED_PIN)
      direct = await startDirectOwner(PAIRED, PAIRED_PIN, model)
      await direct.prepare(ref('paired-direct'))
      const client = await direct.service().client(ref('paired-direct'))
      await client.chat('paired-direct-chat', { title: 'Tools', cwd: direct.workspace })
      const [runtime] = direct.runtimes
      expect(runtime && mercuryOwnerBindsToolSessions(runtime)).toBe(true)
    }, 180_000)
  }
)

describe.skipIf(COMBINED === '' || !ON_MAC)(
  `Quirky tools on the real ${PIN.generation} gateway, through the manager`,
  () => {
    const run = realOwners((model) => startRealOwner(COMBINED, model))
    let main: { chat: MercuryChat; chatKey: string } | null = null
    const opened = () => {
      if (!main) {
        throw new Error('the bound chat did not open')
      }
      return main
    }

    it('binds the scoped grant and proves the MCP session the lease negotiated', async () => {
      expect(PIN.expect.managerLifecycle).toBe(true)
      expect(PIN.expect.mcpSessionBinding).toBe(true)
      main = await run.open('real-tools', 'propose')
      expect(main.chat.status.state).toBe('attached')
      const [runtime] = run.started().harness.runtimes
      expect(runtime?.capabilities).toEqual(PIN.expect.runtimeCapabilities)
      expect(runtime?.ignored).toEqual([])
      expect(runtime && mercuryOwnerBindsToolSessions(runtime)).toBe(true)
      const { stack } = run.started()
      expect(stack.registered.get(main.chatKey)?.binding.scope).toBe('propose')
    }, 180_000)

    it('reads through the gate as the chat and turn Quirky dispatched', async () => {
      const { stack } = run.started()
      const { chat, chatKey } = opened()
      run.model.scriptToolCall('mcp-read', 'mcp__quirky_read_status_get', { args: {} })
      const rendered = await dispatch(stack, chatKey, chat, '[[mq:mcp-read]] Read.')
      expect(stack.gateCalls).toEqual([`${chatKey}:status.get`])
      expect(rendered).toContain('TOOL_RESULT')
    }, 180_000)

    it('holds a proposal after the native approval, then applies it once on the Quirky approval', async () => {
      const { stack } = run.started()
      const { chat, chatKey } = opened()
      run.model.scriptToolCall('mcp-propose', 'mcp__quirky_bot_update_propose', {
        botId: 'b1',
        baseRevision: mercuryBotRevision(stack.bot()),
        name: 'Renamed'
      })
      const rendered = await dispatch(stack, chatKey, chat, '[[mq:mcp-propose]] Rename.')
      expect(rendered).toContain('pending')
      expect(stack.writes).toEqual([])
      expect(stack.holds).toHaveLength(1)
      stack.holds[0]?.('approved')
      await until(() => stack.writes.length === 1, 'the approved change')
      expect(stack.bot().name).toBe('Renamed')
      const again = await dispatch(stack, chatKey, chat, '[[mq:mcp-propose]] Again.')
      expect(again).toContain('stale_revision')
      expect(stack.writes).toEqual(['b1'])
    }, 240_000)

    it('refuses malformed arguments from the model without writing a proposal', async () => {
      const { stack } = run.started()
      const { chat, chatKey } = opened()
      run.model.scriptToolCall('mcp-malformed', 'mcp__quirky_bot_update_propose', {
        botId: 'b1',
        name: 5
      })
      const before = stack.store.pending().length
      const rendered = await dispatch(stack, chatKey, chat, '[[mq:mcp-malformed]] Go.')
      expect(rendered).toMatch(/invalid/i)
      expect(stack.store.pending()).toHaveLength(before)
    }, 180_000)

    it('lets a turn no person sent read, but never propose', async () => {
      const { stack } = run.started()
      const { chat, chatKey } = opened()
      run.model.scriptToolCall('mcp-script-read', 'mcp__quirky_read_status_get', { args: {} })
      const reads = stack.gateCalls.length
      await dispatch(stack, chatKey, chat, '[[mq:mcp-script-read]] Read.', LOCAL_CLI)
      expect(stack.gateCalls).toHaveLength(reads + 1)
      run.model.scriptToolCall('mcp-script-propose', 'mcp__quirky_bot_update_propose', {
        botId: 'b1',
        baseRevision: mercuryBotRevision(stack.bot()),
        name: 'From a script'
      })
      const holds = stack.holds.length
      const rendered = await dispatch(
        stack,
        chatKey,
        chat,
        '[[mq:mcp-script-propose]] Rename.',
        LOCAL_CLI
      )
      expect(rendered).toContain('origin_unconfirmed')
      expect(stack.holds).toHaveLength(holds)
      expect(stack.bot().name).not.toBe('From a script')
    }, 240_000)

    it('routes a read that names a paired host to that host, never to this one', async () => {
      const { stack } = run.started()
      const { chat, chatKey } = opened()
      run.model.scriptToolCall('mcp-remote', 'mcp__quirky_read_worktree_list', {
        args: {},
        host: 'runtime:build-box'
      })
      await dispatch(stack, chatKey, chat, '[[mq:mcp-remote]] List the build box worktrees.')
      expect(stack.gateCalls.at(-1)).toBe(`${chatKey}:worktree.list@runtime:build-box`)
    }, 180_000)

    it('refuses an ended turn and a replayed call at the bridge the owner bound', async () => {
      const { harness, stack } = run.started()
      const { chatKey } = opened()
      const bound = stack.registered.get(chatKey)
      const ended = stack.lastTurns.get(chatKey)
      if (!bound || !ended) {
        throw new Error('the bound chat ran no turn')
      }
      const profileKey = mercuryProfileKey(ref('real-tools'))
      const bridge = await rawBridge(
        join(
          mercuryProfilePaths(harness.mercuryRoot, profileKey).dataDir,
          MERCURY_MCP_ENDPOINT_FILE
        ),
        {
          'mercury-session': bound.binding.mercurySessionId,
          'mercury-policy-digest': bound.binding.policyDigest,
          'mercury-session-capability': bound.capability
        }
      )
      const turn = (turnId: string, callId = randomBytes(16).toString('hex')) => ({
        'mercury-turn': turnId,
        'mercury-call': callId,
        'mercury-call-origin': 'interactive'
      })
      const reads = stack.gateCalls.length
      stack.turns.end(chatKey, ended)
      expect(await bridge.call('quirky_read_status_get', { args: {} }, turn(ended))).toMatchObject({
        ok: false,
        error: { code: 'no_turn' }
      })
      stack.turns.admit(chatKey, 'turn-replayed', { kind: 'owner' })
      const once = turn('turn-replayed')
      expect(await bridge.call('quirky_read_status_get', { args: {} }, once)).toMatchObject({
        ok: true
      })
      expect(await bridge.call('quirky_read_status_get', { args: {} }, once)).toMatchObject({
        ok: false,
        error: { code: 'session_revoked' }
      })
      stack.turns.end(chatKey, 'turn-replayed')
      expect(stack.gateCalls).toHaveLength(reads + 1)
    }, 180_000)

    it("serves nothing to an owner whose endpoint was revoked, so it can't read or propose", async () => {
      const { stack } = run.started()
      const revoked = await run.open('real-tools-revoked', 'propose')
      stack.bridge.revoke(mercuryProfileKey(ref('real-tools-revoked')))
      const reads = stack.gateCalls.length
      const holds = stack.holds.length
      const pending = stack.store.pending().length
      run.model.scriptToolCall('mcp-revoked-read', 'mcp__quirky_read_status_get', { args: {} })
      await dispatch(stack, revoked.chatKey, revoked.chat, '[[mq:mcp-revoked-read]] Read.')
      run.model.scriptToolCall('mcp-revoked-propose', 'mcp__quirky_bot_update_propose', {
        botId: 'b1',
        baseRevision: mercuryBotRevision(stack.bot()),
        name: 'Revoked'
      })
      await dispatch(stack, revoked.chatKey, revoked.chat, '[[mq:mcp-revoked-propose]] Rename.')
      expect(stack.gateCalls).toHaveLength(reads)
      expect(stack.holds).toHaveLength(holds)
      expect(stack.store.pending()).toHaveLength(pending)
      expect(stack.bot().name).not.toBe('Revoked')
    }, 240_000)

    it('offers a read-only chat no propose tool', async () => {
      const { stack } = run.started()
      const readOnly = await run.open('real-tools-read', 'read')
      run.model.scriptToolCall('mcp-propose-read', 'mcp__quirky_bot_update_propose', {
        botId: 'b1',
        baseRevision: mercuryBotRevision(stack.bot()),
        name: 'Nope'
      })
      const holds = stack.holds.length
      await dispatch(stack, readOnly.chatKey, readOnly.chat, '[[mq:mcp-propose-read]] Try.')
      expect(stack.holds).toHaveLength(holds)
    }, 180_000)
  }
)
