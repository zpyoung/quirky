// Main decides which chats run on Mercury: the adapter starts only a session that the Avatar or a
// Bot runtime bound, on a profile that is ready, and it touches no owner before both hold.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MERCURY_SUPERVISOR_AGENT,
  mercuryBlockText,
  type MercuryProfileReadiness
} from '../../shared/mercury-profiles'
import { bindDurableDispatchOrigins } from '../mercury/__fixtures__/durable-dispatch-origins'
import { FakeMercuryNativeGateway } from '../mercury/__fixtures__/fake-mercury-native-gateway'
import { isJson } from '../mercury/__fixtures__/fake-mercury-wire'
import { mercuryDispatchOrigins } from '../mercury/mercury-dispatch-origins'
import { emptyMercuryPolicyGrant } from '../mercury/mercury-execution-policy'
import { MercuryNativeConnection } from '../mercury/mercury-native-connection'
import type { MercuryProfileRecord, MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import { mercuryProfileKey, mercuryProfilePaths } from '../mercury/mercury-profile-store'
import { MercurySessionClient } from '../mercury/mercury-session-client'
import { MercurySessionService } from '../mercury/mercury-session-service'
import { MercurySessionStore } from '../mercury/mercury-session-store'
import type { MercurySubmissionSpend } from '../mercury/mercury-spend-turn'
import { MERCURY_MCP_BINDING_HEADERS } from '../mercury-tools/mercury-mcp-bridge'
import { planMercuryToolBind } from '../mercury-tools/mercury-tool-binder'
import { MercuryToolBindings } from '../mercury-tools/mercury-tool-bindings'
import { MercuryToolTurns } from '../mercury-tools/mercury-tool-turns'
import { mercuryOriginProfile } from './mercury-supervisor-dispatch-spend'
import {
  MercurySupervisorAdapter,
  type MercurySupervisorChat,
  type MercurySupervisorProfiles,
  type MercurySupervisorSessions
} from './mercury-supervisor-adapter'
import {
  MercurySessionUnboundError,
  type MercurySupervisorSession
} from './mercury-supervisor-sessions'
import { MERCURY_SUPERVISOR_STRUCTURED_AGENT } from './mercury-supervisor-metadata'
import { bindMercuryAdmissionLookup, mercuryChatHoldsLostTurn } from './mercury-supervisor-receipts'
import { MercuryProfileRefusedError } from '../mercury/mercury-profile-service'
import { StructuredAgentRegistry } from '../native-chat/agent-session-wire/structured-agent-registry'
import { StructuredAgentSessionAdapterRouter } from '../native-chat/agent-session-wire/structured-agent-session-adapter-router'
import type { StructuredAgentSessionEventSink } from '../native-chat/agent-session-wire/structured-agent-session-event-sink'
import {
  isAgentSessionPreSpawnError,
  type StructuredAgentSessionAcquireInput
} from '../native-chat/agent-session-wire/structured-agent-session-adapter'

const BOT: MercuryProfileSlot = { quirkyProfileId: 'default', role: 'bot', botId: 'bot-1' }
const OWNER_PID = 4321
const GATEWAY_SESSION = 'gateway-session-1'
const RECORD: MercuryProfileRecord = {
  engine: 'mercury',
  model: 'claude-sonnet-5-5',
  storeGeneration: 0,
  paused: false,
  archivedAt: null,
  consent: null,
  providerFault: null,
  soulAppliedHash: null,
  soulConflictHash: null,
  credentialRef: '0'.repeat(32),
  updatedAt: 1
}

// the host journal is only read to map a queued card's hand-off id back to the id it was queued as
vi.mock('../native-chat/agent-session-wire/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    conversationJournal: async () => ({ submissions: () => [] })
  })
}))

function input(sessionId: string) {
  return {
    identity: {
      sessionId,
      workspaceId: 'folder:bot-home',
      hostId: 'local',
      agent: MERCURY_SUPERVISOR_AGENT,
      providerHandle: null
    },
    fence: 1,
    spawnToken: `spawn-${sessionId}`,
    launch: {
      location: {
        executionHostId: 'local' as const,
        wslDistro: null,
        workspaceId: 'bot-home',
        workspaceKind: 'folder' as const
      },
      accountHome: { variable: 'QUIRKY_MERCURY_ROOT', path: '/tmp/mercury' },
      launchDirectory: '/tmp/bot-home'
    }
  }
}

function harness(options: {
  bound?: Record<string, MercurySupervisorSession>
  readiness?: MercuryProfileReadiness
  installed?: boolean
  toolTurns?: MercuryToolTurns
  sessions?: MercurySupervisorSessions
}) {
  const chat: MercurySupervisorChat = {
    isFenced: false,
    sessionId: GATEWAY_SESSION,
    subscribe: vi.fn(() => () => {}),
    submit: vi.fn(),
    rows: vi.fn(() => []),
    admissions: vi.fn(() => []),
    openPrompts: vi.fn(() => []),
    cancel: vi.fn(async () => {}),
    resolveUnknown: vi.fn(async () => {}),
    flush: vi.fn(async () => {}),
    respondToApproval: vi.fn(async () => {}),
    answerClarification: vi.fn(async () => {})
  }
  const openChat = vi.fn(async () => chat)
  const client = vi.fn(async () => ({
    ownerPid: OWNER_PID,
    chat: openChat,
    recordedAdmissions: vi.fn(async () => [])
  }))
  const profiles: MercurySupervisorProfiles = {
    readiness: vi.fn((): MercuryProfileReadiness => options.readiness ?? { state: 'ready' }),
    ref: vi.fn((slot: MercuryProfileSlot) => ({ executionHostId: 'host-scope', ...slot })),
    record: vi.fn(() => RECORD),
    openOwnerTurn: vi.fn(),
    openUnattendedTurn: vi.fn()
  }
  const adapter = new MercurySupervisorAdapter({
    agent: MERCURY_SUPERVISOR_AGENT,
    resolveSession: (sessionId) => options.bound?.[sessionId] ?? null,
    profiles: () => (options.installed === false ? null : profiles),
    sessions: () => options.sessions ?? { client },
    ...(options.toolTurns ? { toolTurns: options.toolTurns } : {}),
    readProcessStartTime: async () => 1_700_000_000_000,
    logger: { warn: () => {}, error: () => {} }
  })
  return { adapter, chat, client, openChat, profiles }
}

describe('Mercury supervisor launch boundary', () => {
  it('refuses a chat main never bound to the Avatar or a Bot before touching any profile or owner', async () => {
    const h = harness({})

    const refusal = await h.adapter.acquire(input('generic-chat')).catch((error: unknown) => error)

    expect(isAgentSessionPreSpawnError(refusal)).toBe(true)
    expect(Reflect.get(Object(refusal), 'cause')).toBeInstanceOf(MercurySessionUnboundError)
    expect(h.profiles.readiness).not.toHaveBeenCalled()
    expect(h.client).not.toHaveBeenCalled()
    expect(h.openChat).not.toHaveBeenCalled()
  })

  it('refuses a bound chat on a host without Mercury profiles, or one whose profile is blocked', async () => {
    const bound: Record<string, MercurySupervisorSession> = {
      'bot-chat': { slot: BOT, title: 'Helper · Home', tools: 'none' }
    }
    const uninstalled = harness({ bound, installed: false })
    await expect(uninstalled.adapter.acquire(input('bot-chat'))).rejects.toMatchObject({
      reason: 'runtimeNotInstalled'
    })
    expect(uninstalled.client).not.toHaveBeenCalled()
    expect(uninstalled.openChat).not.toHaveBeenCalled()

    const blocked = harness({ bound, readiness: { state: 'blocked', reason: 'consent-required' } })
    const refusal = await blocked.adapter
      .acquire(input('bot-chat'))
      .catch((error: unknown) => error)
    const cause: unknown = Reflect.get(Object(refusal), 'cause')
    expect(cause).toBeInstanceOf(MercuryProfileRefusedError)
    expect(Reflect.get(Object(cause), 'reason')).toEqual({
      state: 'blocked',
      reason: 'consent-required'
    })
    // the chat shows the same charge-confirmation text Settings does
    expect(Reflect.get(Object(refusal), 'message')).toBe(mercuryBlockText('consent-required'))
    expect(blocked.client).not.toHaveBeenCalled()
    expect(blocked.openChat).not.toHaveBeenCalled()
  })

  it("opens a bound Bot chat on that bot's own profile with the tool-free grant and the owner as its process", async () => {
    const h = harness({
      bound: { 'bot-chat': { slot: BOT, title: 'Helper · Home', tools: 'none' } }
    })

    const acquired = await h.adapter.acquire(input('bot-chat'))

    expect(h.client).toHaveBeenCalledExactlyOnceWith(
      { executionHostId: 'host-scope', ...BOT },
      emptyMercuryPolicyGrant('bot')
    )
    expect(h.openChat).toHaveBeenCalledExactlyOnceWith('bot-chat', {
      title: 'Helper · Home',
      cwd: '/tmp/bot-home'
    })
    expect(acquired.process).toMatchObject({ pid: OWNER_PID, hostId: 'local' })
    // the owner serves the profile's other chats too, so recovery may never signal it
    expect(h.adapter.providerProcessShared(MERCURY_SUPERVISOR_AGENT)).toBe(true)
    expect(h.adapter.providerProcessShared('claude')).toBe(false)
  })

  it("proves the owner's session for the chat when it opens, and continues only that session", async () => {
    const h = harness({
      bound: { 'bot-chat': { slot: BOT, title: 'Helper · Home', tools: 'none' } }
    })
    const open = async (
      providerHandle: StructuredAgentSessionAcquireInput['identity']['providerHandle'],
      fence: number
    ) => {
      const base = input('bot-chat')
      const acquired = await h.adapter.acquire({
        ...base,
        fence,
        identity: { ...base.identity, providerHandle },
        events: timelineSink()
      })
      const opened = await h.adapter.open({
        sessionId: 'bot-chat',
        fence,
        acquisitionGeneration: acquired.acquisitionGeneration,
        signal: new AbortController().signal
      })
      await h.adapter.closeSession('bot-chat')
      return opened.link
    }
    const handle = {
      transport: 'mercury-native',
      agent: MERCURY_SUPERVISOR_AGENT,
      nativeId: GATEWAY_SESSION
    }

    // a new chat proves the session Mercury created for it, at the fence it was started under
    expect(await open(null, 1)).toMatchObject({ handle, origin: 'created', mintedAtFence: 1 })
    // after a restart the same chat continues that session under its new fence
    expect(await open(handle, 2)).toMatchObject({ handle, origin: 'resumed', mintedAtFence: 2 })
    // a chat that proved another session, or another agent's, is never bound to this one
    for (const other of [
      { ...handle, nativeId: 'gateway-session-2' },
      { ...handle, agent: 'claude' },
      { ...handle, transport: 'claude-sdk' }
    ]) {
      const refusal = await open(other, 3).catch((error: unknown) => error)
      expect(isAgentSessionPreSpawnError(refusal)).toBe(true)
    }
  })

  it('reports active connection model rather than legacy stored model on open and resume', async () => {
    const h = harness({
      bound: {
        'avatar-chat': {
          slot: { role: 'avatar', quirkyProfileId: 'default' },
          title: 'Avatar',
          tools: 'propose'
        }
      }
    })
    vi.mocked(h.profiles.record).mockReturnValue({
      ...RECORD,
      model: 'claude-sonnet-5-5',
      active: {
        provider: 'openai',
        model: 'gpt-5',
        protocol: 'chat',
        billing: { kind: 'token' }
      }
    })
    const base = input('avatar-chat')
    const acquired = await h.adapter.acquire({ ...base, fence: 2, events: timelineSink() })
    const opened = await h.adapter.open({
      sessionId: 'avatar-chat',
      fence: 2,
      acquisitionGeneration: acquired.acquisitionGeneration,
      signal: new AbortController().signal
    })
    expect(opened.reportedOptions).toEqual({ model: 'gpt-5' })
    await h.adapter.closeSession('avatar-chat')
  })

  it('refuses a launch on another host before touching any profile or owner', async () => {
    const h = harness({
      bound: { 'bot-chat': { slot: BOT, title: 'Helper · Home', tools: 'propose' } }
    })
    const local = input('bot-chat')
    const remote: StructuredAgentSessionAcquireInput = {
      ...local,
      launch: {
        ...local.launch,
        location: { ...local.launch.location, executionHostId: 'runtime:build-box' }
      }
    }

    const refusal = await h.adapter.acquire(remote).catch((error: unknown) => error)

    expect(isAgentSessionPreSpawnError(refusal)).toBe(true)
    expect(h.profiles.readiness).not.toHaveBeenCalled()
    expect(h.client).not.toHaveBeenCalled()
  })
})

function timelineSink(): StructuredAgentSessionEventSink {
  return {
    appendItem: () => {},
    appendTombstone: () => {},
    publish: () => {},
    tryAppendTransition: () => ({ accepted: true }),
    journalItems: () => null
  }
}

describe('Mercury supervisor dispatch', () => {
  const spend: MercurySubmissionSpend = {
    authorize: () => ({ token: null }),
    admitted: () => {},
    close: () => {}
  }
  const send = (clientMessageId: string) => ({
    sessionId: 'bot-chat',
    clientMessageId,
    fence: 1,
    body: {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'Rename it' }]
    }
  })
  const receipt = (admissionId: string) => ({
    admissionId,
    status: 'queued' as const,
    outcome: null,
    executionGeneration: 1,
    authorityEpoch: 1,
    sequence: null,
    resultText: null,
    unknownExecution: false
  })

  it('admits each turn under the sender Quirky recorded, once, and gives back a send Mercury refused', async () => {
    const turns = new MercuryToolTurns()
    const h = harness({
      bound: { 'bot-chat': { slot: BOT, title: 'Helper · Home', tools: 'propose' } },
      toolTurns: turns
    })
    vi.mocked(h.profiles.openOwnerTurn).mockReturnValue(spend)
    const origins = bindDurableDispatchOrigins(mercuryOriginProfile(h.profiles, BOT))
    // the host acquires with a timeline sink and opens before it hands over any message
    const attach = async (): Promise<void> => {
      const acquired = await h.adapter.acquire({ ...input('bot-chat'), events: timelineSink() })
      await h.adapter.open({
        sessionId: 'bot-chat',
        fence: 1,
        acquisitionGeneration: acquired.acquisitionGeneration,
        signal: new AbortController().signal
      })
    }
    try {
      await attach()
      mercuryDispatchOrigins.mark(
        { sessionId: 'bot-chat', messageId: 'm1', body: send('m1').body },
        { kind: 'owner' }
      )
      vi.mocked(h.chat.submit)
        .mockResolvedValueOnce({ state: 'rejected', submissionId: 'x', reason: 'Mercury is busy.' })
        .mockResolvedValueOnce({ state: 'admitted', submissionId: 'x', receipt: receipt('turn-1') })

      expect(await h.adapter.dispatch(send('m1'))).toMatchObject({ state: 'rejected' })
      expect(turns.isAdmitted('bot-chat', 'turn-1')).toBe(false)
      // the refused message is given back, so the chat attached again can still send it
      expect(await h.adapter.closeSession('bot-chat')).toBe(true)
      expect(h.chat.flush).toHaveBeenCalledTimes(1)
      await attach()
      expect(await h.adapter.dispatch(send('m1'))).toMatchObject({ state: 'accepted' })
      expect(turns.originOf('bot-chat', 'turn-1')).toEqual({ kind: 'owner' })

      // the same message again, or one nobody marked, never reaches the owner
      expect(await h.adapter.dispatch(send('m1'))).toMatchObject({ state: 'rejected' })
      expect(await h.adapter.dispatch(send('m2'))).toMatchObject({ state: 'rejected' })
      expect(h.chat.submit).toHaveBeenCalledTimes(2)
      expect(h.profiles.openUnattendedTurn).not.toHaveBeenCalled()
    } finally {
      origins.close()
    }
  })
})

describe('Mercury supervisor chat tools', () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
  })

  /** The adapter over a real session client and tool bindings, on one scripted owner. */
  async function toolRig() {
    const fake = await new FakeMercuryNativeGateway().listen()
    fake.describeOverride = (described) => ({
      ...described,
      capabilities: [
        ...(Array.isArray(described.capabilities) ? described.capabilities : []),
        'mcp-session-binding-v1'
      ],
      mcp_session_binding: {
        contract: 'mcp-session-binding-v1',
        versions: [1],
        headers: Object.values(MERCURY_MCP_BINDING_HEADERS)
      }
    })
    const root = await mkdtemp(join(tmpdir(), 'mercury-adapter-tools-'))
    const store = new MercurySessionStore(root)
    const bindings = new MercuryToolBindings()
    const toolTurns = new MercuryToolTurns()
    toolTurns.onSessionEnded((chatKey) => bindings.revokeChat(chatKey))
    let revision = 1
    const bound: Record<string, MercurySupervisorSession> = {
      'bot-chat': { slot: BOT, title: 'Helper · Home', tools: 'propose' }
    }
    const leases: ReturnType<FakeMercuryNativeGateway['lease']>[] = []
    const openClient = () =>
      new MercurySessionClient({
        ref: { executionHostId: 'host-scope', ...BOT },
        store,
        acquire: async () => {
          const lease = Object.assign(fake.lease(), { ownerPid: OWNER_PID })
          leases.push(lease)
          return lease
        },
        reconnectDelaysMs: [5, 5, 5],
        connect: (lease) =>
          MercuryNativeConnection.open(lease, {
            requestTimeoutMs: 400,
            heartbeatIntervalMs: 60_000
          }),
        binder: (request) =>
          planMercuryToolBind(
            {
              bridge: { endpoint: () => ({ url: 'http://127.0.0.1:1/mcp/bot', token: 'token' }) },
              bindings,
              tools: () => [
                {
                  name: 'quirky_bot_get',
                  description: 'Read this bot.',
                  inputSchema: { type: 'object' },
                  kind: 'read',
                  run: async () => null
                }
              ],
              session: (chatKey) => {
                const session = bound[chatKey]
                return session ? { slot: session.slot, scope: session.tools } : null
              },
              slotKey: (slot) => mercuryProfileKey({ executionHostId: 'host-scope', ...slot }),
              writeEndpoint: async () => {},
              nextRevision: () => (revision += 1)
            },
            request
          )
      })
    let sessionClient = openClient()
    cleanups.push(async () => {
      await sessionClient.shutdown()
      await fake.close()
      await store.settled()
      await rm(root, { recursive: true, force: true })
    })
    const { adapter } = harness({
      bound,
      toolTurns,
      sessions: { client: async () => sessionClient }
    })
    /** What the bridge finds for the capability, session and policy the owner holds now. */
    const served = () => {
      const { id, binding } = fake.onlySession()
      const carried = fake.methods('session.policy.bind').at(-1)?.params.mcp_session
      return isJson(carried)
        ? bindings.find(String(carried.capability), id, binding?.digest ?? '')
        : null
    }
    const crashOwner = () => {
      fake.restart()
      leases.at(-1)?.retire({ reason: 'crashed' })
    }
    /** The profile stops, and its next client reattaches the chats with unsettled work. */
    const replaceClient = async () => {
      await sessionClient.fence('profile-stopped')
      fake.restart()
      sessionClient = openClient()
      await sessionClient.resumeRecorded()
    }
    return { adapter, bound, crashOwner, fake, replaceClient, served, sessionClient }
  }

  it('serves a chat its tools again when it is reopened on the connection it was closed on', async () => {
    const { adapter, fake, served } = await toolRig()
    await adapter.acquire(input('bot-chat'))
    expect(served()).toMatchObject({ chatKey: 'bot-chat', state: 'active' })
    expect(fake.methods('session.policy.bind')).toHaveLength(1)

    await adapter.closeSession('bot-chat')
    expect(served()).toBeNull()

    await adapter.acquire(input('bot-chat'))
    expect(served()).toMatchObject({ chatKey: 'bot-chat', state: 'active' })
    const binds = fake.methods('session.policy.bind')
    expect(binds).toHaveLength(2)
    expect(binds[1]?.connection).toBe(binds[0]?.connection)
  })

  it('refuses to reopen a chat whose tools the owner will not bind, and binds them on the next try', async () => {
    const { adapter, fake, served } = await toolRig()
    await adapter.acquire(input('bot-chat'))
    await adapter.closeSession('bot-chat')
    fake.failAfterEffect.add('session.policy.bind')

    const refusal = await adapter.acquire(input('bot-chat')).catch((error: unknown) => error)
    expect(isAgentSessionPreSpawnError(refusal)).toBe(true)
    expect(served()).toBeNull()

    await adapter.acquire(input('bot-chat'))
    expect(served()).toMatchObject({ chatKey: 'bot-chat', state: 'active' })
  })

  it('serves a reopened chat its tools after its lost turn was reattached while no runtime named it', async () => {
    const { adapter, bound, crashOwner, served, sessionClient } = await toolRig()
    await adapter.acquire(input('bot-chat'))
    const chat = await sessionClient.chat('bot-chat', { title: 'Helper · Home', cwd: null })
    await chat.submit('Work')
    await adapter.closeSession('bot-chat')
    const session = bound['bot-chat']
    delete bound['bot-chat']

    crashOwner()
    await vi.waitFor(() => expect(chat.admissions()).toMatchObject([{ state: 'unknown' }]))
    expect(served()).toBeNull()

    bound['bot-chat'] = session
    await adapter.acquire(input('bot-chat'))
    expect(served()).toMatchObject({ chatKey: 'bot-chat', state: 'active' })
  })

  it('reports the turn a profile stop lost while its fenced chat is open, and serves the replacement its tools', async () => {
    const { adapter, replaceClient, served, sessionClient } = await toolRig()
    await adapter.acquire(input('bot-chat'))
    const chat = await sessionClient.chat('bot-chat', { title: 'Helper · Home', cwd: null })
    await chat.submit('Work')
    await replaceClient()

    expect(adapter.providerChildSuperseded('bot-chat')).toBe(true)
    expect(await adapter.admissions('bot-chat')).toMatchObject([{ state: 'unknown' }])

    // as the host replaces it: the old child ends, which also ends the tools its successor bound
    await adapter.closeSession('bot-chat')
    expect(served()).toBeNull()
    await adapter.acquire(input('bot-chat'))
    expect(adapter.providerChildSuperseded('bot-chat')).toBe(false)
    expect(served()).toMatchObject({ chatKey: 'bot-chat', state: 'active' })
  })
})

it("frees a finished chat's place in a full session record without a restart", async () => {
  const fake = await new FakeMercuryNativeGateway().listen()
  const mercuryRoot = await mkdtemp(join(tmpdir(), 'mercury-full-record-'))
  const session: MercurySupervisorSession = { slot: BOT, title: 'Helper · Home', tools: 'none' }
  const used = Array.from({ length: 255 }, (_, index) => `used-${index}`)
  const bound = Object.fromEntries([...used, 'tidy-up', 'next'].map((key) => [key, session]))
  const service = new MercurySessionService({
    mercuryRoot,
    acquire: async () => Object.assign(fake.lease(), { ownerPid: OWNER_PID }),
    connect: (lease) =>
      MercuryNativeConnection.open(lease, { requestTimeoutMs: 400, heartbeatIntervalMs: 60_000 }),
    chatInUse: (chatKey) => h.adapter.chatInUse(chatKey)
  })
  const h = harness({ bound, sessions: service })
  const router = new StructuredAgentSessionAdapterRouter(
    new StructuredAgentRegistry([
      { definition: MERCURY_SUPERVISOR_STRUCTURED_AGENT, adapter: h.adapter }
    ]),
    () => h.adapter.closeAll()
  )
  const key = mercuryProfileKey(h.profiles.ref(BOT))
  const store = new MercurySessionStore(mercuryProfilePaths(mercuryRoot, key).root)
  try {
    const recorded = used.map((chatKey) => [
      chatKey,
      {
        createRequestId: `create-${chatKey}`,
        title: chatKey,
        cwd: null,
        sessionId: `owner-${chatKey}`,
        cursor: null,
        admissions: [],
        prompts: []
      }
    ])
    await mkdir(dirname(store.path), { recursive: true })
    await writeFile(
      store.path,
      JSON.stringify({ version: 1, sessions: Object.fromEntries(recorded) })
    )
    await router.acquire(input('tidy-up'))

    // its run is over, but the chat is still attached
    delete bound['tidy-up']
    await expect(router.acquire(input('next'))).rejects.toThrow(/as many sessions as Quirky tracks/)

    expect(await router.closeSession('tidy-up')).toBe(true)
    router.acknowledgeSessionRelease('tidy-up')
    await router.acquire(input('next'))

    const kept = (await store.sessions()).map(([chatKey]) => chatKey)
    expect(kept).toEqual([...used, 'next'])

    // a dropped chat holds no lost turn, whether or not a runtime still names it
    bindMercuryAdmissionLookup((sessionId) => h.adapter.admissions(sessionId))
    expect(await mercuryChatHoldsLostTurn('tidy-up')).toBe(false)
    bound['tidy-up'] = session
    expect(await mercuryChatHoldsLostTurn('tidy-up')).toBe(false)
  } finally {
    bindMercuryAdmissionLookup(null)
    await service.shutdown()
    await fake.close()
    await rm(mercuryRoot, { recursive: true, force: true })
  }
})
