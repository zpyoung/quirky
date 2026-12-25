import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session-mutation-envelope'
import { agentSessionProviderHandleChainHead } from '../../shared/agent-session-provider-handle'
import { isAgentSessionQuirkyStopCause } from '../../shared/agent-session-quirky-stop'
import type { AvatarSessionState, AvatarSettings } from '../../shared/avatar/avatar-types'
import {
  MERCURY_SUPERVISOR_AGENT,
  type MercuryProfileReadiness
} from '../../shared/mercury-profiles'
import {
  createStructuredAgentSessionId,
  isStructuredAgentSessionIdFor
} from '../../shared/structured-agent-session-create'
import { createStructuredAgentSessionOperationId } from '../../shared/structured-agent-session-mutation'
import { structuredAgentSessionTabId } from '../../shared/structured-agent-session-projection'
import { structuredAgentSessionMessageSendMutation } from '../../shared/structured-agent-session-send-mutation'
import { AvatarDatabase } from '../avatar/avatar-database'
import { mintAvatarOperationId, sendAvatarHostTurn } from '../avatar/avatar-host-turns'
import { sendMercuryAvatarSeedTo } from '../avatar/avatar-mercury-seed'
import { AvatarRuntime } from '../avatar/avatar-runtime'
import { createAvatarSessionStateFile } from '../avatar/avatar-session-state-file'
import { createAvatarStores } from '../avatar/avatar-stores'
import type { FakeLease } from '../mercury/__fixtures__/fake-mercury-lease'
import { FakeMercuryNativeGateway } from '../mercury/__fixtures__/fake-mercury-native-gateway'
import type { MercuryChatViewer } from '../mercury/mercury-chat-contract'
import { mercuryDispatchOrigins } from '../mercury/mercury-dispatch-origins'
import { MercurySupervisorBusyError } from '../mercury/mercury-migration-coordinator'
import type { MercuryProfileRecord, MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import { MercuryProfileRefusedError } from '../mercury/mercury-profile-service'
import { turnRow } from '../mercury/mercury-chat-rows'
import { MercuryNativeConnection } from '../mercury/mercury-native-connection'
import { MercurySessionClient } from '../mercury/mercury-session-client'
import { MercurySessionStore, type MercuryStoredAdmission } from '../mercury/mercury-session-store'
import { MercurySpendLedger } from '../mercury/mercury-spend-ledger'
import type { MercurySubmissionSpend } from '../mercury/mercury-spend-turn'
import {
  closeTestJournalHostDatabase,
  openTestJournalHostDatabase
} from '../native-chat/agent-session-journal/journal-host-database-test-support'
import { StructuredAgentRegistry } from '../native-chat/agent-session-wire/structured-agent-registry'
import { createTestParams } from '../native-chat/agent-session-wire/structured-agent-session-create-test-fixture'
import { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-host'
import { TrackedTestRecoveryCapsule } from '../native-chat/agent-session-wire/structured-agent-session-host-test-recovery-capsule'
import type { StructuredAgentSessionLogger } from '../native-chat/agent-session-wire/structured-agent-session-logger'
import {
  recordingStructuredAgentSessionLogger,
  type RecordedStructuredAgentSessionLog
} from '../native-chat/agent-session-wire/structured-agent-session-logger-test-support'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { AgentSessionRecordStore } from '../runtime/agent-session-record-store'
import { openTestAgentSessionRecordStore } from '../runtime/agent-session-record-store-test-harness'
import {
  MercurySupervisorAdapter,
  type MercurySupervisorChat,
  type MercurySupervisorProfiles
} from './mercury-supervisor-adapter'
import { mercuryOriginProfile } from './mercury-supervisor-dispatch-spend'
import { MERCURY_SUPERVISOR_STRUCTURED_AGENT } from './mercury-supervisor-metadata'
import {
  bindMercurySupervisorSessions,
  resolveMercurySupervisorSession
} from './mercury-supervisor-sessions'
import {
  avatarMercuryPort,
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
const RUNTIME_CALLER = { callerKey: 'trusted-local:runtime' }

const profilesHostState = vi.hoisted(() => ({
  engine: 'mercury' as 'claude' | 'mercury',
  readiness: { state: 'ready' } as MercuryProfileReadiness,
  unattended: false
}))

vi.mock('../mercury/mercury-profiles-host', () => ({
  getMercuryProfiles: () => ({
    quirkyProfileId: 'default',
    service: {
      engine: () => profilesHostState.engine,
      readiness: () => profilesHostState.readiness,
      spending: { unattendedReady: () => profilesHostState.unattended }
    }
  }),
  installMercuryProfiles: () => {}
}))

let root: string
let spendLedger: MercurySpendLedger | null = null
let host: StructuredAgentSessionHost
let store: AgentSessionRecordStore
let recoveryCapsule: TrackedTestRecoveryCapsule
let chat: MercurySupervisorChat
let activeModel: string | null
let settings: AvatarSettings
let spawnCounter: number
let subscribedListeners: MercuryChatViewer[]
let runtime: AvatarRuntime
let avatarDb: AvatarDatabase | null = null
let submittedTexts: { sessionId: string; text: string; model: string | null }[]
let avatarWarnings: { message: string; fields: Record<string, unknown> }[]
let hostWarnings: {
  logger: StructuredAgentSessionLogger
  entries: RecordedStructuredAgentSessionLog[]
}

function opId(): string {
  return createStructuredAgentSessionOperationId(randomUUID, Date.now())
}

function diagnostics(extra?: Record<string, unknown>): string {
  return JSON.stringify(
    {
      ...extra,
      avatarState: runtime.state(),
      avatarWarnings,
      hostWarnings: hostWarnings.entries.map((entry) => ({
        message: entry.message,
        fields: entry.fields
      }))
    },
    null,
    2
  )
}

function requireCurrentSessionId(): string {
  const sessionId = runtime.currentSessionId()
  expect(sessionId, diagnostics()).not.toBeNull()
  if (sessionId === null) {
    throw new Error(`Expected live Avatar session id, got null.\n${diagnostics()}`)
  }
  expect(
    isStructuredAgentSessionIdFor(MERCURY_SUPERVISOR_AGENT, sessionId),
    diagnostics({ sessionId })
  ).toBe(true)
  return sessionId
}

function requireRecordFence(sessionId: string): number {
  const record = store.getRecord(sessionId)
  expect(record, diagnostics({ sessionId })).not.toBeNull()
  if (!record) {
    throw new Error(`Expected session record for ${sessionId}.\n${diagnostics()}`)
  }
  return record.lease.runtimeFence
}

async function queuedCards(sessionId: string) {
  const page = await host.history({ sessionId, direction: 'tail', limit: 20 })
  return page.page.queuedMessages ?? []
}

function makeChat(gatewaySessionId: string): MercurySupervisorChat {
  subscribedListeners = []
  const admissions: MercuryStoredAdmission[] = []
  return {
    sessionId: gatewaySessionId,
    isFenced: false,
    subscribe: vi.fn((listener: MercuryChatViewer) => {
      subscribedListeners.push(listener)
      return () => {
        const index = subscribedListeners.indexOf(listener)
        if (index !== -1) {
          subscribedListeners.splice(index, 1)
        }
      }
    }),
    submit: vi.fn(async (text: string, options?: { submissionId?: string }) => {
      submittedTexts.push({ sessionId: gatewaySessionId, text, model: activeModel })
      const submissionId = options?.submissionId ?? `sub-${submittedTexts.length}`
      const admissionId = `turn-${submittedTexts.length}`
      admissions.push({
        submissionId,
        textDigest: createHash('sha256').update(text).digest('hex'),
        admissionId,
        state: 'started',
        outcome: null,
        authorityEpoch: 1,
        executionGeneration: 1,
        cursor: null,
        sentOn: null,
        unconfirmed: false,
        cancelRequested: false,
        updatedAt: Date.now()
      })
      for (const listener of subscribedListeners) {
        listener([{ kind: 'item', item: turnRow(admissionId, 'running', { now: Date.now() }) }])
      }
      return {
        state: 'admitted' as const,
        submissionId,
        receipt: {
          admissionId,
          status: 'started' as const,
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
    admissions: vi.fn(() => structuredClone(admissions)),
    openPrompts: vi.fn(() => []),
    cancel: vi.fn(async (submissionId: string) => {
      const admission = admissions.find((entry) => entry.submissionId === submissionId)
      if (admission) {
        admission.cancelRequested = true
        admission.state = 'terminal'
        admission.outcome = 'cancelled'
      }
    }),
    resolveUnknown: vi.fn(async () => {}),
    flush: vi.fn(async () => {}),
    respondToApproval: vi.fn(async () => {}),
    answerClarification: vi.fn(async () => {})
  }
}

async function bootHarness(
  options: { enabled?: boolean; saved?: AvatarSessionState; activeModel?: string | null } = {}
) {
  profilesHostState.engine = 'mercury'
  profilesHostState.readiness = { state: 'ready' }
  profilesHostState.unattended = false
  activeModel = options.activeModel ?? null
  settings = {
    enabled: options.enabled ?? true,
    engine: { agent: 'claude', model: null },
    fallback: null
  }
  hostWarnings = recordingStructuredAgentSessionLogger()
  avatarWarnings = []
  const profiles: MercurySupervisorProfiles = {
    readiness: vi.fn(() => profilesHostState.readiness),
    ref: vi.fn((slot: MercuryProfileSlot) => ({ executionHostId: 'host-scope', ...slot })),
    record: vi.fn((): MercuryProfileRecord =>
      activeModel === null
        ? BASE_RECORD
        : {
            ...BASE_RECORD,
            active: {
              provider: 'openai',
              model: activeModel,
              protocol: 'chat',
              billing: { kind: 'token' }
            }
          }
    ),
    openOwnerTurn: vi.fn(() => SPEND),
    openUnattendedTurn: vi.fn(() => {
      if (!profilesHostState.unattended) {
        throw new MercuryProfileRefusedError({ state: 'trigger', reason: 'unattended-unmetered' })
      }
      return SPEND
    })
  }
  spendLedger = new MercurySpendLedger({ directory: join(root, 'spend') })
  spendLedger.heartbeat()
  const ledger = spendLedger
  mercuryDispatchOrigins.bind({
    store: () => ledger.origins,
    profileOf: () => mercuryOriginProfile(profiles, AVATAR_SLOT)
  })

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
    logger: hostWarnings.logger
  })
  store = await openTestAgentSessionRecordStore(root)
  recoveryCapsule = new TrackedTestRecoveryCapsule(root)
  host = new StructuredAgentSessionHost({
    agents: new StructuredAgentRegistry([
      { definition: MERCURY_SUPERVISOR_STRUCTURED_AGENT, adapter }
    ]),
    logger: hostWarnings.logger,
    store,
    adapter,
    journalDatabase: openTestJournalHostDatabase(root),
    recoveryCapsule,
    claimKeyId: 'key-1',
    mintSpawnToken: () => `spawn-${++spawnCounter}`,
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    now: () => Date.now()
  })
  setStructuredAgentSessionHost(host)

  const stateFile = createAvatarSessionStateFile(() => root)
  if (options.saved) {
    stateFile.save(options.saved)
  }
  avatarDb = new AvatarDatabase(root)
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
      mintSessionId: (agent) => createStructuredAgentSessionId(agent, randomUUID),
      launch: async ({ sessionId, prompt, origin }) => {
        const tabId = structuredAgentSessionTabId(sessionId)
        const params = createTestParams(undefined, {
          envelope: {
            sessionId,
            clientOperationId: opId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          },
          surfaceTabId: tabId,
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
        const created = await host.create(RUNTIME_CALLER, params, {})
        if (!created.ok) {
          throw new Error(`${created.refusal.code}: ${created.refusal.message}`)
        }
        await sendMercuryAvatarSeedTo(host, sessionId, prompt, origin)
        return { tabId: created.value.tabId ?? tabId }
      },
      resume: async () => {},
      providerConversationOf: (sessionId) => {
        const record = store.getRecord(sessionId)
        const head = record ? agentSessionProviderHandleChainHead(record.providerHandleChain) : null
        return head?.handle.nativeId ?? null
      },
      sessionHealth: (sessionId) => {
        const record = store.getRecord(sessionId)
        if (!record) {
          return 'missing'
        }
        const evidence = record.lease.deathEvidence
        return evidence &&
          !evidence.hostClosed &&
          !isAgentSessionQuirkyStopCause(evidence.runtimeEnd)
          ? 'crashed'
          : 'alive'
      },
      onDeath: async () => () => {},
      worktreeIdOf: async () => 'folder:avatar-home'
    },
    gate: { invoke: async () => ({ result: null }), endTurn: () => {} },
    mercury: avatarMercuryPort(),
    logger: {
      info: () => {},
      warn: (message, fields) => avatarWarnings.push({ message, fields })
    }
  })
  bindAvatarMercurySupervision({
    switchEngineWhenIdle: (write, stopRunning) => runtime.switchEngineWhenIdle(write, stopRunning),
    switchMercuryConnection: (shareHistory, write) =>
      runtime.switchMercuryConnection(shareHistory, write),
    currentSessionId: () => runtime.currentSessionId(),
    isLiveSession: (sessionId) => runtime.isLiveSession(sessionId)
  })
}

async function teardownHarness(): Promise<void> {
  runtime.dispose()
  await host.flushAllStreamedEvents()
  await recoveryCapsule.settled()
  setStructuredAgentSessionHost(null)
  bindMercurySupervisorSessions('avatar', null)
  closeTestJournalHostDatabase(root)
  avatarDb?.close()
  avatarDb = null
  mercuryDispatchOrigins.bind(null)
  spendLedger?.release()
  spendLedger = null
}

async function waitIdle(sessionId: string): Promise<void> {
  await vi.waitFor(async () => {
    expect(await host.isWorking(sessionId), diagnostics({ sessionId })).toBe(false)
  })
}

function completeCurrentTurn(admissionId: string): void {
  for (const listener of subscribedListeners) {
    listener([{ kind: 'turn-ended', admissionId, state: 'interrupted', outcome: 'cancellation' }])
  }
}

async function cancelActiveTurn(sessionId: string): Promise<void> {
  const cancelResult = await host.cancel(CALLER, {
    envelope: {
      sessionId,
      clientOperationId: opId(),
      expectedRuntimeFence: requireRecordFence(sessionId),
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.cancel',
        sessionId,
        fields: {}
      })
    }
  })
  expect(cancelResult, diagnostics({ sessionId, cancelResult })).toMatchObject({
    ok: true,
    value: { cancelled: true }
  })
}

async function sendOwnerMessage(sessionId: string, text: string, operationId = opId()) {
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text }]
  }
  mercuryDispatchOrigins.mark({ sessionId, messageId: operationId, body }, { kind: 'owner' })
  const mutation = structuredAgentSessionMessageSendMutation({
    sessionId,
    clientOperationId: operationId,
    expectedRuntimeFence: requireRecordFence(sessionId),
    body,
    delivery: 'queue-if-active'
  })
  return host.send(CALLER, { ...mutation, userSend: true })
}

async function queueOwnerMessage(
  sessionId: string,
  text: string,
  operationId = opId()
): Promise<string> {
  await vi.waitFor(async () => {
    expect(await host.isWorking(sessionId), diagnostics({ sessionId })).toBe(true)
  })
  const result = await sendOwnerMessage(sessionId, text, operationId)
  expect(result, diagnostics({ sessionId, operationId, result })).toMatchObject({
    ok: true,
    value: { queued: { messageId: operationId, state: 'waiting' } }
  })
  return operationId
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-mercury-switch-'))
  spawnCounter = 0
  submittedTexts = []
  chat = makeChat(GATEWAY_SESSION)
  await bootHarness()
})

afterEach(async () => {
  await teardownHarness()
  await rm(root, { recursive: true, force: true })
})

describe('switchAvatarMercuryConnection', () => {
  it('refuses while busy without calling write or mutating the session, and starts fresh by default with old chat readable', async () => {
    await runtime.reconcile(true)
    const firstSession = requireCurrentSessionId()
    expect(submittedTexts, diagnostics({ firstSession })).toHaveLength(1)

    const queuedId = await queueOwnerMessage(firstSession, 'Follow-up after switch')
    const write = vi.fn(async () => {})

    await expect(switchAvatarMercuryConnection(false, write)).rejects.toBeInstanceOf(
      MercurySupervisorBusyError
    )
    expect(write).not.toHaveBeenCalled()
    expect(runtime.currentSessionId(), diagnostics()).toBe(firstSession)

    // Stopping the active turn pauses the queue so the queued card stays waiting while idle.
    await cancelActiveTurn(firstSession)
    completeCurrentTurn('turn-1')
    await waitIdle(firstSession)

    chat = makeChat('gateway-session-2')
    activeModel = 'gpt-5'
    await switchAvatarMercuryConnection(false, async () => {
      await write()
    })
    expect(write).toHaveBeenCalledTimes(1)

    expect(resolveMercurySupervisorSession(firstSession)).toBeNull()
    expect(await queuedCards(firstSession)).toEqual([
      expect.objectContaining({
        messageId: queuedId,
        state: 'returned',
        returnedReason: 'Mercury connection changed. Review before sending.'
      })
    ])

    const nextSession = requireCurrentSessionId()
    expect(nextSession).not.toBe(firstSession)
    expect(submittedTexts.at(-1)).toMatchObject({ sessionId: 'gateway-session-2', model: 'gpt-5' })
  })

  it('holds unsent owner messages as returned cards across restart and resumes natively with the new model when shareHistory is true', async () => {
    await runtime.reconcile(true)
    const sessionId = requireCurrentSessionId()
    const queuedId = await queueOwnerMessage(sessionId, 'Check stage deploys')

    await cancelActiveTurn(sessionId)
    completeCurrentTurn('turn-1')
    await waitIdle(sessionId)

    await expect(
      switchAvatarMercuryConnection(true, async () => {
        throw new Error('owner retire failed')
      })
    ).rejects.toThrow('owner retire failed')
    expect(runtime.currentSessionId(), diagnostics()).toBe(sessionId)
    expect(await queuedCards(sessionId)).toMatchObject([{ messageId: queuedId, state: 'returned' }])

    activeModel = 'gpt-5'
    await switchAvatarMercuryConnection(true, async () => {})
    expect(runtime.currentSessionId(), diagnostics()).toBe(sessionId)
    expect(await queuedCards(sessionId)).toMatchObject([
      {
        messageId: queuedId,
        state: 'returned',
        returnedReason: 'Mercury connection changed. Review before sending.'
      }
    ])

    await teardownHarness()
    await bootHarness({ activeModel: 'gpt-5' })
    await runtime.start()
    expect(requireCurrentSessionId()).toBe(sessionId)

    const resumeResult = await host.queuedMessagesResume(CALLER, {
      envelope: {
        sessionId,
        clientOperationId: opId(),
        expectedRuntimeFence: requireRecordFence(sessionId),
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.queuedMessagesResume',
          sessionId,
          fields: {}
        })
      }
    })
    expect(resumeResult, diagnostics({ sessionId, resumeResult })).toMatchObject({ ok: true })
    expect(submittedTexts).toHaveLength(1)
    expect(await queuedCards(sessionId)).toMatchObject([{ messageId: queuedId, state: 'returned' }])

    const sendResult = await host.queuedMessageSend(CALLER, {
      envelope: {
        sessionId,
        clientOperationId: opId(),
        expectedRuntimeFence: requireRecordFence(sessionId),
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.queuedMessageSend',
          sessionId,
          fields: { messageId: queuedId }
        })
      },
      messageId: queuedId
    })
    expect(sendResult, diagnostics({ sessionId, sendResult })).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(submittedTexts, diagnostics({ sessionId })).toHaveLength(2))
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
    const firstSession = requireCurrentSessionId()
    const queuedId = await queueOwnerMessage(firstSession, 'Held while disabled')

    await cancelActiveTurn(firstSession)
    completeCurrentTurn('turn-1')
    await waitIdle(firstSession)

    await runtime.setEnabled(false)
    expect(runtime.currentSessionId(), diagnostics()).toBeNull()

    await switchAvatarMercuryConnection(false, async () => {})
    expect(runtime.state(), diagnostics()).toMatchObject({
      status: 'down',
      downReason: 'disabled',
      sessionId: null
    })
    expect(await queuedCards(firstSession)).toMatchObject([
      { messageId: queuedId, state: 'returned' }
    ])

    await teardownHarness()
    await bootHarness({ enabled: false, activeModel: 'gpt-5' })
    await runtime.start()
    expect(runtime.state(), diagnostics()).toMatchObject({
      status: 'down',
      downReason: 'disabled',
      sessionId: null
    })
    expect(await queuedCards(firstSession)).toMatchObject([
      { messageId: queuedId, state: 'returned' }
    ])

    chat = makeChat('gateway-session-fresh')
    await runtime.setEnabled(true)
    const freshSession = requireCurrentSessionId()
    expect(freshSession).not.toBe(firstSession)
    expect(submittedTexts.at(-1)).toMatchObject({
      sessionId: 'gateway-session-fresh',
      model: 'gpt-5'
    })
  })
})

describe('a Mercury owner that dies mid-turn', () => {
  it("ends the turn, and takes new work once your next message resolves it, never an unattended one's", async () => {
    const fake = await new FakeMercuryNativeGateway().listen()
    const leases: FakeLease[] = []
    const sessions = new MercurySessionStore(join(root, 'mercury-sessions'))
    const client = new MercurySessionClient({
      ref: { executionHostId: 'host-scope', ...AVATAR_SLOT },
      store: sessions,
      acquire: async () => {
        const lease = fake.lease()
        leases.push(lease)
        return lease
      },
      connect: (lease) => MercuryNativeConnection.open(lease, { requestTimeoutMs: 400 }),
      reconnectDelaysMs: [10, 20, 40, 80, 160, 320, 640]
    })
    try {
      const mercury = await client.chat('avatar', { title: 'Avatar', cwd: null })
      chat = mercury
      await runtime.reconcile(true)
      const sessionId = requireCurrentSessionId()
      const queuedId = await queueOwnerMessage(sessionId, 'Then tell me the result')

      await vi.waitFor(() =>
        expect(mercury.rows().map(({ body }) => body)).toContainEqual(
          expect.objectContaining({ kind: 'turn', state: 'running' })
        )
      )
      fake.restart()
      for (const lease of leases) {
        lease.retire({ reason: 'crashed' })
      }
      await waitIdle(sessionId)
      // the queued message was written before anyone could check the lost turn, so it waits
      expect(await queuedCards(sessionId)).toMatchObject([
        { messageId: queuedId, state: 'waiting' }
      ])

      profilesHostState.unattended = true
      expect(
        await sendAvatarHostTurn(
          host,
          sessionId,
          'A scheduled wake',
          mintAvatarOperationId(Date.now())
        )
      ).toMatchObject({ ok: false })
      expect(fake.methods('prompt.submit')).toHaveLength(2)
      expect(fake.methods('prompt.resolve_unknown')).toHaveLength(0)
      expect(mercury.admissions()[0]).toMatchObject({ state: 'unknown' })

      expect(await sendOwnerMessage(sessionId, 'I checked, carry on')).toMatchObject({ ok: true })
      await vi.waitFor(() =>
        expect(
          fake.onlySession().admissions.map(({ text }) => text),
          diagnostics({ sessionId })
        ).toEqual([expect.any(String), 'I checked, carry on'])
      )
      expect(mercury.admissions()[0]).toMatchObject({ state: 'terminal', outcome: 'interrupted' })
    } finally {
      await client.shutdown()
      await fake.close()
      await sessions.settled()
    }
  })
})
