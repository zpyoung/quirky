import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session-mutation-envelope'
import type { AvatarSessionState, AvatarSettings } from '../../shared/avatar/avatar-types'
import { MERCURY_SUPERVISOR_AGENT } from '../../shared/mercury-profiles'
import { structuredAgentSessionMessageSendMutation } from '../../shared/structured-agent-session-send-mutation'
import { AvatarDatabase } from '../avatar/avatar-database'
import { AvatarRuntime } from '../avatar/avatar-runtime'
import { createAvatarSessionStateFile } from '../avatar/avatar-session-state-file'
import { createAvatarStores } from '../avatar/avatar-stores'
import { sendMercuryAvatarSeedTo } from '../avatar/avatar-mercury-seed'
import {
  bindDurableDispatchOrigins,
  type DurableDispatchOrigins
} from '../mercury/__fixtures__/durable-dispatch-origins'
import { mercuryDispatchOrigins } from '../mercury/mercury-dispatch-origins'
import { MercurySupervisorBusyError } from '../mercury/mercury-migration-coordinator'
import type { MercuryProfileRecord, MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import type { MercurySubmissionSpend } from '../mercury/mercury-spend-turn'
import { openTestJournalHostDatabase } from '../native-chat/agent-session-journal/journal-host-database-test-support'
import { StructuredAgentRegistry } from '../native-chat/agent-session-wire/structured-agent-registry'
import { createTestParams } from '../native-chat/agent-session-wire/structured-agent-session-create-test-fixture'
import { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-host'
import { hostTestOperationId } from '../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { TrackedTestRecoveryCapsule } from '../native-chat/agent-session-wire/structured-agent-session-host-test-recovery-capsule'
import { recordingStructuredAgentSessionLogger } from '../native-chat/agent-session-wire/structured-agent-session-logger-test-support'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { AgentSessionRecordStore } from '../runtime/agent-session-record-store'
import { openTestAgentSessionRecordStore } from '../runtime/agent-session-record-store-test-harness'
import { MercurySupervisorAdapter, type MercurySupervisorChat } from './mercury-supervisor-adapter'
import { mercuryOriginProfile } from './mercury-supervisor-dispatch-spend'
import { MERCURY_SUPERVISOR_STRUCTURED_AGENT } from './mercury-supervisor-metadata'
import { resolveMercurySupervisorSession } from './mercury-supervisor-sessions'
import {
  bindAvatarMercurySupervision,
  switchAvatarMercuryConnection
} from './mercury-supervisor-startup'

const AVATAR_SLOT: MercuryProfileSlot = { quirkyProfileId: 'default', role: 'avatar' }
const GATEWAY_SESSION = 'gateway-session-1'
const BASE_RECORD: MercuryProfileRecord = {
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
const SPEND: MercurySubmissionSpend = {
  authorize: () => ({ token: null }),
  admitted: () => {},
  close: () => {}
}
const CALLER = { callerKey: 'desktop-ui' }

const profilesHostState = vi.hoisted(() => ({
  engine: 'mercury' as 'claude' | 'mercury',
  unattended: false
}))

vi.mock('../mercury/mercury-profiles-host', () => ({
  getMercuryProfiles: () => ({
    quirkyProfileId: 'default',
    service: {
      engine: () => profilesHostState.engine,
      readiness: () => ({ state: 'ready' as const }),
      spending: { unattendedReady: () => profilesHostState.unattended }
    }
  }),
  installMercuryProfiles: () => {}
}))

let root: string
let origins: DurableDispatchOrigins
let host: StructuredAgentSessionHost
let store: AgentSessionRecordStore
let recoveryCapsule: TrackedTestRecoveryCapsule
let chat: MercurySupervisorChat
let activeModel: string | null
let settings: AvatarSettings
let sessionCounter: number
let subscribedListeners: ((updates: never) => void)[]
let runtime: AvatarRuntime
let avatarDb: AvatarDatabase
let submittedTexts: { sessionId: string; text: string; model: string | null }[]

function opId(): string {
  return hostTestOperationId()
}

async function queuedCards(sessionId: string) {
  const page = await host.history({ sessionId, direction: 'tail', limit: 20 })
  return page.page.queuedMessages ?? []
}

function makeChat(gatewaySessionId: string): MercurySupervisorChat {
  subscribedListeners = []
  return {
    sessionId: gatewaySessionId,
    subscribe: vi.fn((listener) => {
      subscribedListeners.push(listener as never)
      return () => {}
    }),
    submit: vi.fn(async (text: string) => {
      submittedTexts.push({ sessionId: gatewaySessionId, text, model: activeModel })
      return {
        state: 'admitted' as const,
        submissionId: `sub-${submittedTexts.length}`,
        receipt: {
          admissionId: `turn-${submittedTexts.length}`,
          status: 'queued' as const,
          outcome: null,
          executionGeneration: 1,
          authorityEpoch: 1,
          sequence: null,
          resultText: null,
          unknownExecution: false
        }
      }
    }),
    rows: vi.fn(() => []),
    admissions: vi.fn(() => []),
    openPrompts: vi.fn(() => []),
    cancel: vi.fn(async () => {}),
    flush: vi.fn(async () => {}),
    respondToApproval: vi.fn(async () => {}),
    answerClarification: vi.fn(async () => {})
  }
}

async function bootHarness(options: { enabled?: boolean; saved?: AvatarSessionState } = {}) {
  profilesHostState.engine = 'mercury'
  profilesHostState.unattended = false
  activeModel = null
  settings = {
    enabled: options.enabled ?? true,
    engine: { agent: 'claude', model: null },
    fallback: null
  }
  const log = recordingStructuredAgentSessionLogger()
  const profiles = {
    readiness: vi.fn(() => ({ state: 'ready' as const })),
    ref: vi.fn((slot: MercuryProfileSlot) => ({ executionHostId: 'host-scope', ...slot })),
    record: vi.fn(() =>
      activeModel === null
        ? BASE_RECORD
        : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests active connection override before cross-slice MercuryProfileRecord union join.
          ({
            ...BASE_RECORD,
            active: {
              provider: 'openai',
              model: activeModel,
              protocol: 'chat',
              billing: { kind: 'token' }
            }
          } as never)
    ),
    openOwnerTurn: vi.fn(() => SPEND),
    openUnattendedTurn: vi.fn(() => SPEND)
  }
  if (!origins) {
    origins = bindDurableDispatchOrigins(mercuryOriginProfile(profiles, AVATAR_SLOT))
  }
  const adapter = new MercurySupervisorAdapter({
    agent: MERCURY_SUPERVISOR_AGENT,
    resolveSession: resolveMercurySupervisorSession,
    profiles: () => profiles,
    sessions: () => ({
      client: async () => ({
        ownerPid: process.pid,
        chat: async () => chat,
        recordedAdmissions: async () => []
      })
    }),
    readProcessStartTime: async () => 1_700_000_000_000,
    logger: log.logger
  })
  store = await openTestAgentSessionRecordStore(root)
  recoveryCapsule = new TrackedTestRecoveryCapsule(root)
  host = new StructuredAgentSessionHost({
    agents: new StructuredAgentRegistry([
      { definition: MERCURY_SUPERVISOR_STRUCTURED_AGENT, adapter }
    ]),
    logger: log.logger,
    store,
    adapter,
    journalDatabase: openTestJournalHostDatabase(root),
    recoveryCapsule,
    claimKeyId: 'key-1',
    mintSpawnToken: () => `spawn-${++sessionCounter}`,
    now: () => Date.now()
  })
  setStructuredAgentSessionHost(host)

  const stateFile = createAvatarSessionStateFile(() => root)
  if (options.saved) {
    stateFile.save(options.saved)
  }
  avatarDb ??= new AvatarDatabase(':memory:')
  const stores = createAvatarStores(avatarDb)
  runtime = new AvatarRuntime({
    settings: () => settings,
    setEnabledSetting: (enabled) => {
      settings.enabled = enabled
    },
    isDesktopHost: true,
    stores,
    visibleRules: async () => [],
    stateFile,
    host: async () => host,
    launcher: {
      ensureHome: async () => ({
        folderWorkspaceId: 'avatar-home',
        workspaceKey: 'folder:avatar-home',
        folderPath: root
      }),
      mintSessionId: () => `avatar-mercury-${++sessionCounter}`,
      launch: async ({ sessionId, prompt, origin }) => {
        const params = createTestParams(undefined, {
          provider: MERCURY_SUPERVISOR_AGENT,
          agent: MERCURY_SUPERVISOR_AGENT,
          accountHome: { variable: 'QUIRKY_MERCURY_ROOT', path: join(root, 'mercury') },
          location: {
            executionHostId: 'local',
            wslDistro: null,
            workspaceId: 'avatar-home',
            workspaceKind: 'folder'
          }
        })
        params.envelope.sessionId = sessionId
        params.envelope.clientOperationId = opId()
        const created = await host.create(CALLER, params, {})
        if (!created.ok) {
          throw new Error(created.refusal.message)
        }
        await sendMercuryAvatarSeedTo(host, sessionId, prompt, origin)
        return { tabId: `tab-${sessionId}` }
      },
      resume: async () => {},
      providerConversationOf: (sessionId) =>
        store.getRecord(sessionId)?.providerHandleChain.at(-1)?.handle.nativeId ?? null,
      sessionHealth: (sessionId) => (store.getRecord(sessionId) ? 'alive' : 'missing'),
      onDeath: async () => () => {},
      worktreeIdOf: async () => 'folder:avatar-home'
    },
    gate: { invoke: async () => ({ result: null }), endTurn: () => {} },
    mercury: {
      engine: () => profilesHostState.engine,
      blocked: () => null,
      unattendedReady: () => profilesHostState.unattended
    },
    logger: { info: () => {}, warn: () => {} }
  })
  bindAvatarMercurySupervision({
    switchEngineWhenIdle: (write, stopRunning) => runtime.switchEngineWhenIdle(write, stopRunning),
    switchMercuryConnection: (shareHistory, write) =>
      runtime.switchMercuryConnection(shareHistory, write),
    currentSessionId: () => runtime.currentSessionId(),
    isLiveSession: (sessionId) => runtime.isLiveSession(sessionId)
  })
}

async function waitIdle(sessionId: string): Promise<void> {
  await vi.waitFor(async () => {
    expect(await host.isWorking(sessionId)).toBe(false)
  })
}

function completeCurrentTurn(admissionId: string): void {
  for (const listener of subscribedListeners) {
    listener([
      { kind: 'turn-ended', admissionId, state: 'completed', outcome: 'complete' }
    ] as never)
  }
}

async function queueOwnerMessage(
  sessionId: string,
  text: string,
  operationId = opId()
): Promise<string> {
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text }]
  }
  mercuryDispatchOrigins.mark({ sessionId, messageId: operationId, body }, { kind: 'owner' })
  const fence = store.getRecord(sessionId)?.lease.runtimeFence ?? 0
  const mutation = structuredAgentSessionMessageSendMutation({
    sessionId,
    clientOperationId: operationId,
    expectedRuntimeFence: fence,
    body,
    delivery: 'queue-if-active'
  })
  const result = await host.send(CALLER, { ...mutation, userSend: true })
  expect(result).toMatchObject({
    ok: true,
    value: { queued: { messageId: operationId, state: 'waiting' } }
  })
  return operationId
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-mercury-switch-'))
  sessionCounter = 0
  submittedTexts = []
  chat = makeChat(GATEWAY_SESSION)
  await bootHarness()
})

afterEach(async () => {
  runtime.dispose()
  await host.flushAllStreamedEvents()
  await recoveryCapsule.settled()
  setStructuredAgentSessionHost(null)
  origins.close()
  await rm(root, { recursive: true, force: true })
})

describe('switchAvatarMercuryConnection', () => {
  it('refuses while busy without calling write or mutating the session, and starts fresh by default with old chat readable', async () => {
    await runtime.reconcile(true)
    const firstSession = runtime.currentSessionId()!
    expect(firstSession).toBe('avatar-mercury-1')
    expect(submittedTexts).toHaveLength(1)

    // Turn 1 is still active on the fake gateway; queue a second owner message behind it.
    const queuedId = await queueOwnerMessage(firstSession, 'Follow-up after switch')
    const write = vi.fn(async () => {})

    await expect(switchAvatarMercuryConnection(false, write)).rejects.toBeInstanceOf(
      MercurySupervisorBusyError
    )
    expect(write).not.toHaveBeenCalled()
    expect(runtime.currentSessionId()).toBe(firstSession)

    // Finish turn 1, then trigger queue pause? Wait — once turn 1 completes, queued drain runs unless stopped;
    // stop the turn so the queued message waits in the journal while the chat is idle.
    const pauseOp = opId()
    await host.cancel(CALLER, {
      envelope: {
        sessionId: firstSession,
        clientOperationId: pauseOp,
        expectedRuntimeFence: store.getRecord(firstSession)!.lease.runtimeFence,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.cancel',
          sessionId: firstSession,
          fields: {}
        })
      }
    })
    completeCurrentTurn('turn-1')
    await waitIdle(firstSession)

    chat = makeChat('gateway-session-2')
    activeModel = 'gpt-5'
    await switchAvatarMercuryConnection(false, async () => {
      await write()
    })
    expect(write).toHaveBeenCalledTimes(1)

    // Old chat is retired (cannot start Mercury) yet still readable with its held returned card.
    expect(resolveMercurySupervisorSession(firstSession)).toBeNull()
    expect(await queuedCards(firstSession)).toEqual([
      expect.objectContaining({
        messageId: queuedId,
        state: 'returned',
        returnedReason: 'Mercury connection changed. Review before sending.'
      })
    ])

    // New fresh chat launched on the new connection.
    const nextSession = runtime.currentSessionId()!
    expect(nextSession).not.toBe(firstSession)
    expect(submittedTexts.at(-1)).toMatchObject({ sessionId: 'gateway-session-2', model: 'gpt-5' })
  })

  it('holds unsent owner messages as returned cards across restart and resumes natively with the new model when shareHistory is true', async () => {
    await runtime.reconcile(true)
    const sessionId = runtime.currentSessionId()!
    const queuedId = await queueOwnerMessage(sessionId, 'Check stage deploys')

    await host.cancel(CALLER, {
      envelope: {
        sessionId,
        clientOperationId: opId(),
        expectedRuntimeFence: store.getRecord(sessionId)!.lease.runtimeFence,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.cancel',
          sessionId,
          fields: {}
        })
      }
    })
    completeCurrentTurn('turn-1')
    await waitIdle(sessionId)

    await expect(
      switchAvatarMercuryConnection(true, async () => {
        throw new Error('owner retire failed')
      })
    ).rejects.toThrow('owner retire failed')
    expect(runtime.currentSessionId()).toBe(sessionId)
    expect(await queuedCards(sessionId)).toMatchObject([{ messageId: queuedId, state: 'returned' }])

    // Now switch with shareHistory = true and a new connection model.
    activeModel = 'gpt-5'
    await switchAvatarMercuryConnection(true, async () => {})
    expect(runtime.currentSessionId()).toBe(sessionId)
    expect(await queuedCards(sessionId)).toMatchObject([
      {
        messageId: queuedId,
        state: 'returned',
        returnedReason: 'Mercury connection changed. Review before sending.'
      }
    ])

    // Simulate a full host restart: close host & runtime, reopen from disk.
    runtime.dispose()
    await host.flushAllStreamedEvents()
    await recoveryCapsule.settled()
    setStructuredAgentSessionHost(null)

    await bootHarness()
    activeModel = 'gpt-5'
    await runtime.start()
    expect(runtime.currentSessionId()).toBe(sessionId)

    // Calling queuedMessagesResume must NOT send the returned card.
    const resumeResult = await host.queuedMessagesResume(CALLER, {
      envelope: {
        sessionId,
        clientOperationId: opId(),
        expectedRuntimeFence: store.getRecord(sessionId)!.lease.runtimeFence,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.queuedMessagesResume',
          sessionId,
          fields: {}
        })
      }
    })
    expect(resumeResult).toMatchObject({ ok: true })
    expect(submittedTexts).toHaveLength(1)
    expect(await queuedCards(sessionId)).toMatchObject([{ messageId: queuedId, state: 'returned' }])

    // Explicit owner review via queuedMessageSend claims the owner origin and resumes natively with the new model.
    const sendOp = opId()
    const sendResult = await host.queuedMessageSend(CALLER, {
      envelope: {
        sessionId,
        clientOperationId: sendOp,
        expectedRuntimeFence: store.getRecord(sessionId)!.lease.runtimeFence,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.queuedMessageSend',
          sessionId,
          fields: { messageId: queuedId }
        })
      },
      messageId: queuedId
    })
    expect(sendResult).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(submittedTexts).toHaveLength(2))
    expect(submittedTexts[1]).toEqual({
      sessionId: GATEWAY_SESSION,
      text: 'Check stage deploys',
      model: 'gpt-5'
    })
    expect(store.getRecord(sessionId)?.providerHandleChain.at(-1)).toMatchObject({
      origin: 'resumed',
      handle: {
        transport: 'mercury-native',
        agent: MERCURY_SUPERVISOR_AGENT,
        nativeId: GATEWAY_SESSION
      }
    })
    expect((await host.readOptions(sessionId)).current.model).toBe('gpt-5')
  })

  it('handles an idle disabled Avatar cleanly across restart and subsequent enable', async () => {
    await runtime.reconcile(true)
    const firstSession = runtime.currentSessionId()!
    const queuedId = await queueOwnerMessage(firstSession, 'Held while disabled')
    await host.cancel(CALLER, {
      envelope: {
        sessionId: firstSession,
        clientOperationId: opId(),
        expectedRuntimeFence: store.getRecord(firstSession)!.lease.runtimeFence,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.cancel',
          sessionId: firstSession,
          fields: {}
        })
      }
    })
    completeCurrentTurn('turn-1')
    await waitIdle(firstSession)

    await runtime.setEnabled(false)
    expect(runtime.currentSessionId()).toBeNull()

    await switchAvatarMercuryConnection(false, async () => {})
    expect(runtime.state()).toMatchObject({
      status: 'down',
      downReason: 'disabled',
      sessionId: null
    })
    expect(await queuedCards(firstSession)).toMatchObject([
      { messageId: queuedId, state: 'returned' }
    ])

    // Re-enabling starts fresh on the new connection.
    chat = makeChat('gateway-session-fresh')
    activeModel = 'gpt-5'
    await runtime.setEnabled(true)
    const freshSession = runtime.currentSessionId()!
    expect(freshSession).not.toBe(firstSession)
    expect(submittedTexts.at(-1)).toMatchObject({
      sessionId: 'gateway-session-fresh',
      model: 'gpt-5'
    })
  })
})
