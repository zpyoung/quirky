// The Mercury avatar's first message takes the route every avatar start takes: the seed send, the
// real structured host and the real Mercury supervisor adapter. Only the owner's chat and the
// profile service are doubles, so a refusal anywhere between them shows here, not on a signed run.

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session-mutation-envelope'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import { MERCURY_SUPERVISOR_AGENT } from '../../shared/mercury-profiles'
import { mintAvatarOperationId } from '../avatar/avatar-host-turns'
import { sendMercuryAvatarSeedTo } from '../avatar/avatar-mercury-seed'
import {
  bindDurableDispatchOrigins,
  type DurableDispatchOrigins
} from '../mercury/__fixtures__/durable-dispatch-origins'
import { FakeMercuryNativeGateway } from '../mercury/__fixtures__/fake-mercury-native-gateway'
import { mercuryDispatchOrigins } from '../mercury/mercury-dispatch-origins'
import { MercuryNativeConnection } from '../mercury/mercury-native-connection'
import type { MercuryProfileRecord, MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import { MercuryProfileRefusedError } from '../mercury/mercury-profile-service'
import { MercurySessionService } from '../mercury/mercury-session-service'
import type { MercurySubmissionSpend } from '../mercury/mercury-spend-turn'
import { openTestJournalHostDatabase } from '../native-chat/agent-session-journal/journal-host-database-test-support'
import { StructuredAgentRegistry } from '../native-chat/agent-session-wire/structured-agent-registry'
import { createTestParams } from '../native-chat/agent-session-wire/structured-agent-session-create-test-fixture'
import { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-host'
import { TrackedTestRecoveryCapsule } from '../native-chat/agent-session-wire/structured-agent-session-host-test-recovery-capsule'
import { HOST_TEST_SESSION as SESSION } from '../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { recordingStructuredAgentSessionLogger } from '../native-chat/agent-session-wire/structured-agent-session-logger-test-support'
import type { AgentSessionRecordStore } from '../runtime/agent-session-record-store'
import { openTestAgentSessionRecordStore } from '../runtime/agent-session-record-store-test-harness'
import { sendAgentTurn } from '../runtime/orchestration/send-agent-turn'
import { mercuryOriginProfile } from './mercury-supervisor-dispatch-spend'
import {
  MercurySupervisorAdapter,
  type MercurySupervisorChat,
  type MercurySupervisorProfiles
} from './mercury-supervisor-adapter'
import type { MercurySupervisorSessions } from './mercury-supervisor-adapter-contract'
import { MERCURY_SUPERVISOR_STRUCTURED_AGENT } from './mercury-supervisor-metadata'

// the host journal is read only to map a queued card back to the id it was queued as
vi.mock('../native-chat/agent-session-wire/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    conversationJournal: async () => ({ submissions: () => [] })
  })
}))

const AVATAR: MercuryProfileSlot = { quirkyProfileId: 'default', role: 'avatar' }
const SEED = 'You are the avatar. Here is what Quirky is running now.'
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
const SPEND: MercurySubmissionSpend = {
  authorize: () => ({ token: null }),
  admitted: () => {},
  close: () => {}
}

let root: string
let origins: DurableDispatchOrigins
let host: StructuredAgentSessionHost
let recoveryCapsule: TrackedTestRecoveryCapsule
let log: ReturnType<typeof recordingStructuredAgentSessionLogger>
let chat: MercurySupervisorChat
let profiles: MercurySupervisorProfiles
let sessions: MercurySupervisorSessions
let adapter: MercurySupervisorAdapter
let store: AgentSessionRecordStore
let created: string
/** Each adapter call the host made, in order, and how it ended. */
let adapterCalls: string[]

function told(error: unknown): string {
  return error instanceof Error
    ? `${error.name}: ${error.message}${error.cause === undefined ? '' : ` <- ${told(error.cause)}`}`
    : String(error)
}

/** `adapter` as the host sees it, with every method call and its outcome written down. */
function recorded<T extends object>(adapter: T): T {
  return new Proxy(adapter, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver)
      if (typeof value !== 'function') {
        return value
      }
      const name = String(property)
      return (...args: unknown[]): unknown => {
        adapterCalls.push(`${name}>`)
        try {
          const result: unknown = Reflect.apply(value, target, args)
          if (result instanceof Promise) {
            return result.then(
              (settled: unknown) => {
                adapterCalls.push(`${name} ok`)
                return settled
              },
              (error: unknown) => {
                adapterCalls.push(`${name} threw ${told(error)}`)
                throw error
              }
            )
          }
          adapterCalls.push(`${name} ok`)
          return result
        } catch (error) {
          adapterCalls.push(`${name} threw ${told(error)}`)
          throw error
        }
      }
    }
  })
}

/** Where the chat's start stands: the host's child and its last end, the lease, the seed's row. */
async function lifecycle(): Promise<Record<string, unknown>> {
  const session = host.collaboratorsForTests().sessions.get(SESSION)
  const ended = session?.lastEndedChild
  const lease = store.getRecord(SESSION)?.lease
  const submissions = (await host.journalSnapshot(SESSION)).submissions
  return {
    created,
    adapterCalls,
    child: session?.child
      ? { phase: session.child.phase, close: session.child.close?.cause ?? null }
      : null,
    ended: ended
      ? {
          cause: ended.cause,
          reason: ended.reason,
          failure: ended.failure?.kind ?? null,
          duringStartup: ended.duringStartup
        }
      : null,
    lease: lease
      ? {
          fence: lease.runtimeFence,
          owner: lease.ownerProcess === null ? null : lease.ownerProcess.pid,
          claim: lease.claimStatus,
          unreconciled: lease.unreconciled,
          deadlineInMs: lease.leaseDeadlineAt - Date.now()
        }
      : null,
    submissions: submissions.map((entry) => ({
      dispatchState: entry.dispatchState,
      rejection: entry.rejection?.kind ?? null
    })),
    warnings: hostWarnings()
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-mercury-seed-route-'))
  chat = {
    sessionId: 'gateway-session-1',
    isFenced: false,
    subscribe: vi.fn(() => () => {}),
    submit: vi.fn(async () => ({
      state: 'admitted' as const,
      submissionId: 'submission-1',
      receipt: {
        admissionId: 'turn-1',
        status: 'queued' as const,
        outcome: null,
        executionGeneration: 1,
        authorityEpoch: 1,
        sequence: null,
        resultText: null,
        unknownExecution: false
      }
    })),
    rows: vi.fn(() => []),
    admissions: vi.fn(() => []),
    openPrompts: vi.fn(() => []),
    cancel: vi.fn(async () => {}),
    resolveUnknown: vi.fn(async () => {}),
    flush: vi.fn(async () => {}),
    respondToApproval: vi.fn(async () => {}),
    answerClarification: vi.fn(async () => {})
  }
  profiles = {
    readiness: vi.fn(() => ({ state: 'ready' as const })),
    ref: vi.fn((slot: MercuryProfileSlot) => ({ executionHostId: 'host-scope', ...slot })),
    record: vi.fn(() => RECORD),
    openOwnerTurn: vi.fn(() => SPEND),
    openUnattendedTurn: vi.fn(() => {
      throw new MercuryProfileRefusedError({ state: 'trigger', reason: 'unattended-unmetered' })
    })
  }
  sessions = {
    client: async () => ({
      ownerPid: process.pid,
      chat: async () => chat,
      recordedAdmissions: async () => []
    })
  }
  origins = bindDurableDispatchOrigins(mercuryOriginProfile(profiles, AVATAR))
  log = recordingStructuredAgentSessionLogger()
  adapterCalls = []
  adapter = recorded(
    new MercurySupervisorAdapter({
      agent: MERCURY_SUPERVISOR_AGENT,
      resolveSession: (sessionId) =>
        sessionId === SESSION ? { slot: AVATAR, title: 'Avatar', tools: 'propose' } : null,
      profiles: () => profiles,
      sessions: () => sessions,
      readProcessStartTime: async () => 1_700_000_000_000,
      logger: log.logger
    })
  )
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
    mintSpawnToken: () => 'spawn-a',
    now: () => Date.now()
  })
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
  params.envelope.clientOperationId = `${Date.now()}-${'a'.repeat(32)}`
  const result = await host.create({ callerKey: 'avatar-launch' }, params, {})
  if (!result.ok) {
    throw new Error(`the avatar chat was not created: ${result.refusal.code}`)
  }
  created = JSON.stringify(Object.keys(result.value))
})

/** What the host and adapter warned of, so a failing case names the step that stopped the start. */
function hostWarnings(): string[] {
  return log.entries.map(
    (entry) =>
      `${entry.message} [${String(entry.fields.scope)}]${
        entry.fields.error === undefined ? '' : `: ${told(entry.fields.error)}`
      }`
  )
}

afterEach(async () => {
  await host.flushAllStreamedEvents()
  await recoveryCapsule.settled()
  origins.close()
  await rm(root, { recursive: true, force: true })
})

it('hands your seed to the avatar profile as your turn, once', async () => {
  const sent = await sendMercuryAvatarSeedTo(host, SESSION, SEED, { kind: 'owner' }).then(
    () => 'sent',
    (error: unknown) => String(error)
  )

  expect({ sent, lifecycle: await lifecycle() }).toMatchObject({ sent: 'sent' })
  expect(chat.submit).toHaveBeenCalledTimes(1)
  expect(chat.submit).toHaveBeenCalledWith(SEED, expect.objectContaining({ spend: SPEND }))
  expect(profiles.openOwnerTurn).toHaveBeenCalledTimes(1)
  expect(profiles.openUnattendedTurn).not.toHaveBeenCalled()
})

it('reopens the chat after its child is put to rest on the same Mercury session, at a new fence', async () => {
  const send = (text: string) =>
    sendMercuryAvatarSeedTo(host, SESSION, text, { kind: 'owner' }).then(
      () => 'sent',
      (error: unknown) => String(error)
    )
  expect({ sent: await send(SEED), lifecycle: await lifecycle() }).toMatchObject({ sent: 'sent' })
  const first = store.getRecord(SESSION)
  // the host rests an idle chat the way its idle sweep does; the next message starts it again
  const { lifetime, serialize } = host.collaboratorsForTests()
  await serialize(SESSION, () => lifetime.stopAgent(SESSION, { cause: 'evict', resting: true }))

  expect({ sent: await send('And now?'), lifecycle: await lifecycle() }).toMatchObject({
    sent: 'sent'
  })
  const again = store.getRecord(SESSION)
  const handle = {
    transport: 'mercury-native',
    agent: MERCURY_SUPERVISOR_AGENT,
    nativeId: 'gateway-session-1'
  }
  expect(first?.providerHandleChain.map(({ handle, origin }) => ({ handle, origin }))).toEqual([
    { handle, origin: 'created' }
  ])
  expect(again?.providerHandleChain.at(-1)).toMatchObject({ handle, origin: 'resumed' })
  expect(again?.lease.runtimeFence).toBeGreaterThan(first?.lease.runtimeFence ?? Infinity)
  expect(chat.submit).toHaveBeenCalledTimes(2)
})

it('makes no billable call for a start nobody asked for without an unattended budget', async () => {
  await expect(
    sendMercuryAvatarSeedTo(host, SESSION, SEED, {
      kind: 'unattended',
      actor: 'avatar',
      reason: 'restart',
      assignmentId: null,
      budgetRef: null
    })
  ).rejects.toThrow("The avatar's first message was not admitted (rejected:")

  expect(chat.submit).not.toHaveBeenCalled()
  // the log names the stable cause and none of the seed's words
  const refusal = log.entries.find(
    (entry) => entry.message === 'a Mercury chat message was not run'
  )
  expect(refusal?.fields, JSON.stringify(await lifecycle(), null, 2)).toMatchObject({
    cause: 'profile-unattended-unmetered'
  })
  expect(JSON.stringify(log.entries)).not.toContain(SEED)
})

it('refuses a seed nobody marked, before any owner call', async () => {
  await expect(sendMercuryAvatarSeedTo(host, SESSION, SEED, undefined)).rejects.toThrow(
    'not admitted'
  )
  expect(chat.submit).not.toHaveBeenCalled()
  expect(
    log.entries.find((entry) => entry.message === 'a Mercury chat message was not run')?.fields,
    JSON.stringify(await lifecycle(), null, 2)
  ).toMatchObject({ cause: 'origin-unmarked' })
})

describe('a chat left open while its profile is stopped', () => {
  let gateway: FakeMercuryNativeGateway
  let service: MercurySessionService

  beforeEach(async () => {
    gateway = await new FakeMercuryNativeGateway().listen()
    gateway.onSubmit = ({ session, admission }) => gateway.complete(session, admission, 'Done.')
    service = new MercurySessionService({
      mercuryRoot: join(root, 'mercury'),
      acquire: async () => Object.assign(gateway.lease(), { ownerPid: process.pid }),
      connect: (lease) =>
        MercuryNativeConnection.open(lease, {
          requestTimeoutMs: 5_000,
          heartbeatIntervalMs: 60_000
        })
    })
    sessions = service
  })

  afterEach(async () => {
    await service.shutdown()
    await gateway.close()
  })

  /** Your message as the composer sends it: behind a running turn, else at once. */
  async function send(text: string): Promise<string | null> {
    const operationId = mintAvatarOperationId(Date.now())
    const body = {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text }]
    }
    mercuryDispatchOrigins.mark(
      { sessionId: SESSION, messageId: operationId, body },
      { kind: 'owner' }
    )
    const outcome = await sendAgentTurn({
      kind: 'structured-session',
      host,
      sessionId: SESSION,
      callerKey: 'desktop-ui',
      turn: {
        body,
        operationId,
        expectedRuntimeFence: store.getRecord(SESSION)?.lease.runtimeFence ?? 0,
        delivery: 'queue'
      }
    })
    return outcome.kind === 'sent' ? (outcome.submission?.dispatchState ?? null) : outcome.kind
  }

  async function turnStates(): Promise<string[]> {
    const { items } = await host.journalSnapshot(SESSION)
    return items.flatMap(({ body }) => (body.kind === 'turn' ? [body.state] : []))
  }

  /** The chat's Stop button, naming the turn as an older client does or none. */
  function pressStop(fields: { turnId?: string }) {
    return host.cancel(
      { callerKey: 'desktop-ui' },
      {
        envelope: {
          sessionId: SESSION,
          clientOperationId: mintAvatarOperationId(Date.now()),
          expectedRuntimeFence: store.getRecord(SESSION)?.lease.runtimeFence ?? 0,
          payloadFingerprint: computeAgentSessionPayloadFingerprint({
            method: 'agentSession.cancel',
            sessionId: SESSION,
            fields
          })
        },
        ...fields
      }
    )
  }

  /** What pausing a profile or changing its model or key does to its chats and its owner. */
  async function stopProfile(): Promise<void> {
    await service.close(profiles.ref(AVATAR), 'profile-stopped')
    gateway.restart()
  }

  const submitted = () => gateway.methods('prompt.submit').map(({ params }) => params.text)

  it('runs the next message on the model the profile was changed to', async () => {
    expect(await send('One')).toBe('accepted')
    await vi.waitFor(async () => expect(await turnStates()).toEqual(['completed']))
    const before = store.getRecord(SESSION)?.lease.runtimeFence ?? Infinity

    vi.mocked(profiles.record).mockReturnValue({ ...RECORD, model: 'claude-opus-5-5' })
    await stopProfile()

    expect({ sent: await send('Two'), lifecycle: await lifecycle() }).toMatchObject({
      sent: 'accepted'
    })
    expect(submitted()).toEqual(['One', 'Two'])
    expect(gateway.sessionIds()).toHaveLength(1)
    const fence = store.getRecord(SESSION)?.lease.runtimeFence ?? 0
    expect(fence).toBeGreaterThan(before)
    expect((await adapter.readOptions?.({ sessionId: SESSION, fence }))?.current).toEqual({
      model: 'claude-opus-5-5'
    })
  })

  it('refuses a message while the profile is paused and runs the next one once it resumes', async () => {
    expect(await send('One')).toBe('accepted')
    await vi.waitFor(async () => expect(await turnStates()).toEqual(['completed']))

    vi.mocked(profiles.readiness).mockReturnValue({ state: 'blocked', reason: 'paused' })
    await stopProfile()
    expect(await send('While paused')).toBe('rejected')

    vi.mocked(profiles.readiness).mockReturnValue({ state: 'ready' })
    expect({ sent: await send('Two'), lifecycle: await lifecycle() }).toMatchObject({
      sent: 'accepted'
    })
    expect(submitted()).toEqual(['One', 'Two'])
  })

  it('runs the next message instead of queueing it behind a turn the stop cut off', async () => {
    gateway.onSubmit = () => {}
    expect(await send('One')).toBe('accepted')
    await vi.waitFor(async () => expect(await turnStates()).toEqual(['running']))
    await stopProfile()
    expect(await host.isWorking(SESSION)).toBe(false)

    gateway.onSubmit = ({ session, admission }) => gateway.complete(session, admission, 'Done.')
    expect({ sent: await send('Two'), lifecycle: await lifecycle() }).toMatchObject({
      sent: 'accepted'
    })
    expect(submitted()).toEqual(['One', 'Two'])
    await vi.waitFor(async () => expect(await turnStates()).toContain('completed'))
    expect(await turnStates()).not.toContain('running')
  })

  it.each(['no turn', 'the turn'])(
    'a Stop naming %s ends the child and settles the turn a mid-turn stop cut off',
    async (naming) => {
      gateway.onSubmit = () => {}
      expect(await send('One')).toBe('accepted')
      await vi.waitFor(async () => expect(await turnStates()).toEqual(['running']))
      const { items } = await host.journalSnapshot(SESSION)
      const turnId = items.flatMap(({ body }) => readAgentJournalTurn(body)?.turnId ?? [])[0]
      await vi.waitFor(() => expect(host.readStatusSummary(SESSION)?.status).toBe('working'))
      await stopProfile()

      const stopped = await pressStop(naming === 'the turn' ? { turnId } : {})

      expect({ stopped, lifecycle: await lifecycle() }).toMatchObject({
        stopped: { ok: true, value: { cancelled: true } },
        lifecycle: { child: null, ended: { cause: 'user-stop' } }
      })
      expect(await turnStates()).toEqual(['interrupted'])
      expect(host.readStatusSummary(SESSION)?.status).not.toBe('working')

      gateway.onSubmit = ({ session, admission }) => gateway.complete(session, admission, 'Done.')
      expect(await send('Two')).toBe('accepted')
      expect(submitted()).toEqual(['One', 'Two'])
    }
  )
})
